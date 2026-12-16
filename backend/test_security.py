import asyncio
import gzip
import json
import os
import sys
import unittest
import uuid
from contextlib import contextmanager
from unittest.mock import patch

# Ensure DATABASE_URL is set before importing app modules
os.environ.setdefault("DATABASE_URL", "postgresql://postgres:test@localhost:5432/dbt_pulse")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi import HTTPException
from pydantic import ValidationError

from app.alerts import _escape_slack_mrkdwn, send_slack_failure_alert
from app.main import ProjectCreate, app, read_upload_bounded
from app.parser import (
    InvalidArtifactError,
    PayloadTooLargeError,
    load_json_bytes,
    parse_manifest,
    parse_run_results,
)
from app.security import (
    SlidingWindowRateLimiter,
    require_admin_key,
    require_ingest_project,
    require_project_access,
    validate_slack_webhook_url,
)


class _FakeUpload:
    def __init__(self, data: bytes, filename: str = "manifest.json"):
        self._data = data
        self._pos = 0
        self.filename = filename

    async def read(self, size: int = -1) -> bytes:
        if self._pos >= len(self._data):
            return b""
        if size < 0:
            chunk = self._data[self._pos :]
            self._pos = len(self._data)
            return chunk
        chunk = self._data[self._pos : self._pos + size]
        self._pos += len(chunk)
        return chunk


async def _call_asgi(method: str, path: str, headers: dict[str, str] | None = None, body: bytes = b""):
    """Minimal ASGI caller so we can test FastAPI routes & middleware without httpx."""
    raw_headers = [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path.split("?")[0],
        "raw_path": path.split("?")[0].encode(),
        "query_string": path.split("?")[1].encode() if "?" in path else b"",
        "headers": raw_headers,
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 80),
    }
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        return {"type": "http.disconnect"}

    status = 500
    resp_headers: dict[str, str] = {}
    resp_body = bytearray()

    async def send(message):
        nonlocal status
        if message["type"] == "http.response.start":
            status = message["status"]
            for k, v in message.get("headers", []):
                resp_headers[k.decode().lower()] = v.decode()
        elif message["type"] == "http.response.body":
            resp_body.extend(message.get("body", b""))

    await app(scope, receive, send)
    return status, resp_headers, bytes(resp_body)


class SecurityTests(unittest.TestCase):
    def test_ssrf_webhook_validation_blocks_unsafe_urls(self):
        unsafe = [
            "http://hooks.slack.com/services/T00/B00/XXX",
            "https://127.0.0.1/services/T00/B00/XXX",
            "https://169.254.169.254/latest/meta-data/",
            "https://evil.example.com/services/T00/B00/XXX",
            "https://user:pass@hooks.slack.com/services/T00/B00/XXX",
            "https://hooks.slack.com:8443/services/T00/B00/XXX",
            "https://hooks.slack.com/other/path",
            "https://hooks.slack.com/services/T00/B00/XXX?foo=bar",
            "file:///etc/passwd",
        ]
        for url in unsafe:
            with self.subTest(url=url):
                with self.assertRaises(ValueError):
                    validate_slack_webhook_url(url)

        valid = "https://hooks.slack.com/services/" + "/".join(
            ["T00000000", "B00000000", "X" * 24]
        )
        self.assertEqual(validate_slack_webhook_url(valid), valid)

    def test_project_create_model_validates_name_and_webhook(self):
        with self.assertRaises(ValidationError):
            ProjectCreate(name="   ")
        with self.assertRaises(ValidationError):
            ProjectCreate(name="demo", slack_webhook_url="http://localhost:8080/hook")
        p = ProjectCreate(
            name="  demo-shop  ",
            slack_webhook_url="https://hooks.slack.com/services/T1/B1/SECRET",
        )
        self.assertEqual(p.name, "demo-shop")

    def test_admin_key_fails_closed(self):
        with patch.dict(os.environ, {"ADMIN_API_KEY": ""}, clear=False):
            with self.assertRaises(HTTPException) as ctx:
                require_admin_key("anything")
            self.assertEqual(ctx.exception.status_code, 503)

        with patch.dict(os.environ, {"ADMIN_API_KEY": "correct-admin-secret"}, clear=False):
            with self.assertRaises(HTTPException) as ctx:
                require_admin_key("wrong")
            self.assertEqual(ctx.exception.status_code, 401)
            self.assertIsNone(require_admin_key("correct-admin-secret"))

    def test_cross_project_access_denied(self):
        proj_a = uuid.uuid4()
        proj_b = uuid.uuid4()
        with self.assertRaises(HTTPException) as ctx:
            require_project_access(proj_b, {"id": proj_a, "name": "A"})
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(
            require_project_access(proj_a, {"id": proj_a, "name": "A"})["name"], "A"
        )

    def test_gzip_bomb_blocked(self):
        # Compress 200 KiB of JSON-like zeros and set limit to 10 KiB
        big_payload = b'{"pad": "' + (b"a" * 200_000) + b'"}'
        compressed = gzip.compress(big_payload)
        self.assertLess(len(compressed), 2048)
        with self.assertRaises(PayloadTooLargeError):
            load_json_bytes(compressed, max_decompressed_bytes=10_000)

    def test_bounded_upload_reader_rejects_oversized(self):
        upload = _FakeUpload(b"x" * 2048)
        with self.assertRaises(HTTPException) as ctx:
            asyncio.run(read_upload_bounded(upload, max_bytes=1024))
        self.assertEqual(ctx.exception.status_code, 413)

    def test_malformed_artifacts_raise_clean_errors(self):
        with self.assertRaises(InvalidArtifactError):
            load_json_bytes(b"\x1f\x8bnot-actually-gzip")
        with self.assertRaises(InvalidArtifactError):
            load_json_bytes(b"not json")
        with self.assertRaises(InvalidArtifactError):
            load_json_bytes(b"[1, 2, 3]")
        with self.assertRaises(InvalidArtifactError):
            parse_manifest({"nodes": "wrong-type"})
        with self.assertRaises(InvalidArtifactError):
            parse_run_results({"metadata": {}, "results": []})  # missing generated_at
        with self.assertRaises(InvalidArtifactError):
            parse_run_results({"metadata": {"generated_at": "not-a-date"}, "results": []})

    def test_slack_escaping_and_whitespace_message_safe(self):
        escaped = _escape_slack_mrkdwn("<!channel> <https://evil.test|click> & `code`")
        self.assertNotIn("<!channel>", escaped)
        self.assertIn("&lt;!channel&gt;", escaped)
        self.assertIn("&amp;", escaped)
        self.assertNotIn("`", escaped)

        # Ensure whitespace-only message doesn't crash even if destination validation is mocked
        with patch("app.alerts.assert_public_destination", return_value=None), patch(
            "urllib.request.OpenerDirector.open", side_effect=OSError("offline")
        ):
            send_slack_failure_alert(
                "https://hooks.slack.com/services/T1/B1/SECRET",
                "demo",
                {"command": "build", "invocation_id": "inv-1", "elapsed_time": 1.2},
                [{"unique_id": "model.x.y", "message": "   \n  "}],
            )

    def test_rate_limiter_enforces_429(self):
        limiter = SlidingWindowRateLimiter()
        limiter.check("test", "1.2.3.4", max_requests=2, window_seconds=60)
        limiter.check("test", "1.2.3.4", max_requests=2, window_seconds=60)
        with self.assertRaises(HTTPException) as ctx:
            limiter.check("test", "1.2.3.4", max_requests=2, window_seconds=60)
        self.assertEqual(ctx.exception.status_code, 429)
        self.assertIn("Retry-After", ctx.exception.headers)

    def test_rate_limiter_bounds_memory_and_evicts_keys(self):
        limiter = SlidingWindowRateLimiter(max_keys=3)
        for i in range(20):
            limiter.check("test", f"ip:{i}", max_requests=5, window_seconds=60)
        self.assertLessEqual(limiter.size(), 3)

    def test_read_only_key_blocked_from_ingest(self):
        with self.assertRaises(HTTPException) as ctx:
            require_ingest_project({"id": uuid.uuid4(), "name": "A", "scope": "read"})
        self.assertEqual(ctx.exception.status_code, 403)
        proj = {"id": uuid.uuid4(), "name": "A", "scope": "write"}
        self.assertEqual(require_ingest_project(proj)["name"], "A")

    def test_deeply_nested_json_raises_invalid_artifact_not_recursion_error(self):
        with patch("app.parser.json.loads", side_effect=RecursionError("maximum recursion depth exceeded")):
            with self.assertRaises(InvalidArtifactError):
                load_json_bytes(b'{"a": 1}')

    def test_snowflake_uppercase_catalog_columns_deduplicated(self):
        manifest = {
            "nodes": {
                "model.shop.orders": {
                    "resource_type": "model",
                    "name": "orders",
                    "columns": {
                        "order_id": {"name": "order_id", "description": "Primary key"},
                    },
                }
            }
        }
        catalog = {
            "nodes": {
                "model.shop.orders": {
                    "columns": {
                        "ORDER_ID": {"type": "NUMBER(38,0)"},
                    }
                }
            }
        }
        nodes = parse_manifest(manifest, catalog)
        self.assertEqual(len(nodes), 1)
        cols = nodes[0]["columns"]
        self.assertEqual(list(cols.keys()), ["order_id"])
        self.assertEqual(cols["order_id"]["type"], "NUMBER(38,0)")
        self.assertEqual(cols["order_id"]["description"], "Primary key")

    def test_missing_invocation_id_generates_unique_ids(self):
        payload = {"metadata": {"generated_at": "2026-12-01T20:00:00Z"}, "results": []}
        s1, _ = parse_run_results(payload)
        s2, _ = parse_run_results(payload)
        self.assertNotEqual(s1["invocation_id"], "unknown")
        self.assertNotEqual(s1["invocation_id"], s2["invocation_id"])

    def test_http_endpoints_auth_headers_and_docs_disabled(self):
        # 1. Health endpoint sets security headers
        status, headers, _ = asyncio.run(_call_asgi("GET", "/health"))
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(headers.get("x-frame-options"), "DENY")
        self.assertEqual(headers.get("referrer-policy"), "no-referrer")
        self.assertIn("default-src 'none'", headers.get("content-security-policy", ""))

        # 2. Docs disabled by default
        status, _, _ = asyncio.run(_call_asgi("GET", "/docs"))
        self.assertEqual(status, 404)

        # 3. Unauthenticated read returns 401 (without hitting DB)
        pid = str(uuid.uuid4())
        status, _, _ = asyncio.run(_call_asgi("GET", f"/v1/projects/{pid}/catalog"))
        self.assertEqual(status, 401)

        # 4 & 5. Invalid UUID and negative limit return 422; cross-project key returns 403
        with patch("app.security.get_db") as mock_db:
            @contextmanager
            def _fake_db():
                class _Conn:
                    def execute(self, *_a, **_kw):
                        class _Cur:
                            def fetchone(self):
                                return {
                                    "id": uuid.UUID(pid),
                                    "name": "demo",
                                    "slack_webhook_url": None,
                                }
                        return _Cur()
                yield _Conn()

            mock_db.side_effect = _fake_db

            status, _, _ = asyncio.run(
                _call_asgi(
                    "GET",
                    "/v1/projects/not-a-uuid/catalog",
                    headers={"X-API-Key": "dbtp_valid"},
                )
            )
            self.assertEqual(status, 422)

            status, _, _ = asyncio.run(
                _call_asgi(
                    "GET",
                    f"/v1/projects/{pid}/catalog?limit=-5",
                    headers={"X-API-Key": "dbtp_valid"},
                )
            )
            self.assertEqual(status, 422)

            other_pid = str(uuid.uuid4())
            status, _, _ = asyncio.run(
                _call_asgi(
                    "GET",
                    f"/v1/projects/{other_pid}/catalog",
                    headers={"X-API-Key": "dbtp_valid"},
                )
            )
            self.assertEqual(status, 403)

            status, _, body_bytes = asyncio.run(
                _call_asgi("GET", "/v1/project", headers={"X-API-Key": "dbtp_valid"})
            )
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body_bytes)["project_id"], pid)

        # 6. Admin endpoints without admin key fail closed
        body = json.dumps({"name": "demo"}).encode()
        with patch.dict(os.environ, {"ADMIN_API_KEY": "secret"}, clear=False):
            status, _, _ = asyncio.run(
                _call_asgi(
                    "POST",
                    "/v1/projects",
                    headers={"Content-Type": "application/json"},
                    body=body,
                )
            )
            self.assertEqual(status, 401)

            status, _, _ = asyncio.run(
                _call_asgi(
                    "PATCH",
                    f"/v1/projects/{pid}",
                    headers={"Content-Type": "application/json"},
                    body=body,
                )
            )
            self.assertEqual(status, 401)

            status, _, _ = asyncio.run(
                _call_asgi(
                    "POST",
                    f"/v1/projects/{pid}/rotate-keys",
                    headers={"Content-Type": "application/json"},
                    body=b'{"target": "both"}',
                )
            )
            self.assertEqual(status, 401)

            status, _, _ = asyncio.run(_call_asgi("DELETE", f"/v1/projects/{pid}"))
            self.assertEqual(status, 401)

        # 7. Lineage endpoint enforces auth
        status, _, _ = asyncio.run(_call_asgi("GET", f"/v1/projects/{pid}/lineage"))
        self.assertEqual(status, 401)


if __name__ == "__main__":
    unittest.main()
