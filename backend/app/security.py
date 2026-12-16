import hashlib
import hmac
import ipaddress
import os
import socket
import threading
import time
import uuid
from collections import OrderedDict, deque
from urllib.parse import urlsplit

from dotenv import load_dotenv
from fastapi import Depends, Header, HTTPException, Request

from app.db import get_db

load_dotenv()

DEFAULT_ALLOWED_WEBHOOK_HOSTS = frozenset({"hooks.slack.com", "hooks.gov.slack.com"})
MAX_WEBHOOK_URL_LENGTH = 512
MAX_RATE_LIMIT_KEYS = max(100, int(os.getenv("MAX_RATE_LIMIT_KEYS", "10000")))


def hash_key(api_key: str) -> str:
    """Hash an API key using HMAC-SHA256 when API_KEY_PEPPER is set, else SHA-256."""
    pepper = os.getenv("API_KEY_PEPPER", "")
    key_bytes = api_key.encode("utf-8")
    if pepper:
        return hmac.new(pepper.encode("utf-8"), key_bytes, hashlib.sha256).hexdigest()
    return hashlib.sha256(key_bytes).hexdigest()


def get_allowed_webhook_hosts() -> frozenset[str]:
    raw = os.getenv("ALLOWED_WEBHOOK_HOSTS", "").strip()
    if not raw:
        return DEFAULT_ALLOWED_WEBHOOK_HOSTS
    return frozenset(h.strip().lower().rstrip(".") for h in raw.split(",") if h.strip())


def validate_slack_webhook_url(url: str | None) -> str | None:
    """Validate that a webhook URL is a strict HTTPS Slack webhook URL."""
    if url is None:
        return None
    cleaned = url.strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_WEBHOOK_URL_LENGTH:
        raise ValueError("Webhook URL exceeds maximum allowed length.")

    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() != "https":
        raise ValueError("Webhook URL must use https://.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Webhook URL must not contain credentials.")
    if parsed.port not in (None, 443):
        raise ValueError("Webhook URL must use standard HTTPS port 443.")
    if parsed.query or parsed.fragment:
        raise ValueError("Webhook URL must not contain query parameters or fragments.")

    hostname = (parsed.hostname or "").lower().rstrip(".")
    allowed_hosts = get_allowed_webhook_hosts()
    if hostname not in allowed_hosts:
        raise ValueError(
            f"Webhook host '{hostname}' is not allowed. Must be an approved Slack webhook host."
        )

    if not parsed.path.startswith("/services/") or ".." in parsed.path.split("/"):
        raise ValueError("Slack webhook URL path must start with /services/.")

    return cleaned


def assert_public_destination(hostname: str, port: int = 443) -> None:
    """Resolve hostname and ensure every address is globally routable (SSRF defense-in-depth)."""
    try:
        addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError(f"Failed to resolve webhook host '{hostname}': {exc}") from exc

    if not addr_infos:
        raise ValueError(f"No IP addresses resolved for webhook host '{hostname}'.")

    for _, _, _, _, sockaddr in addr_infos:
        ip_str = sockaddr[0]
        ip_obj = ipaddress.ip_address(ip_str)
        if (
            not ip_obj.is_global
            or ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise ValueError("Webhook host resolved to a non-public IP address.")


def require_admin_key(
    x_admin_key: str | None = Header(default=None, alias="X-Admin-Key"),
) -> None:
    """Require a valid X-Admin-Key header configured via ADMIN_API_KEY."""
    expected = os.getenv("ADMIN_API_KEY", "").strip()
    if not expected:
        raise HTTPException(
            status_code=503,
            detail="Project administration is disabled: ADMIN_API_KEY is not configured.",
        )
    if not x_admin_key or not hmac.compare_digest(x_admin_key, expected):
        raise HTTPException(status_code=401, detail="Invalid or missing admin key.")


def get_authenticated_project(
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
) -> dict:
    """Authenticate a request via X-API-Key (ingest or read-only) and return its project record."""
    if not x_api_key or not x_api_key.strip():
        raise HTTPException(status_code=401, detail="Missing X-API-Key header.")

    key_hash = hash_key(x_api_key.strip())
    with get_db() as conn:
        project = conn.execute(
            """
            SELECT id, name, slack_webhook_url,
                   CASE WHEN api_key_hash = %s THEN 'write' ELSE 'read' END AS scope
            FROM projects
            WHERE api_key_hash = %s OR read_key_hash = %s
            """,
            (key_hash, key_hash, key_hash),
        ).fetchone()

    if not project:
        raise HTTPException(status_code=401, detail="Invalid API key.")
    return project


def require_ingest_project(
    project: dict = Depends(get_authenticated_project),
) -> dict:
    """Require a write/ingest-scoped API key (rejects read-only dashboard keys)."""
    if project.get("scope", "write") != "write":
        raise HTTPException(
            status_code=403,
            detail="Read-only API keys cannot ingest artifacts. Use a project ingest key.",
        )
    return project


def require_project_access(
    project_id: uuid.UUID,
    project: dict = Depends(get_authenticated_project),
) -> dict:
    """Ensure the authenticated API key belongs to the requested project_id."""
    if str(project["id"]) != str(project_id):
        raise HTTPException(
            status_code=403,
            detail="API key does not have access to this project.",
        )
    return project


class SlidingWindowRateLimiter:
    """Bounded thread-safe in-memory sliding-window rate limiter with stale-key eviction."""

    def __init__(self, max_keys: int = MAX_RATE_LIMIT_KEYS) -> None:
        self._lock = threading.Lock()
        self._max_keys = max(1, max_keys)
        self._hits: OrderedDict[tuple[str, str], deque[float]] = OrderedDict()

    def _evict_if_needed(self, now: float, window_seconds: int) -> None:
        cutoff = now - window_seconds
        while len(self._hits) >= self._max_keys:
            oldest_key, oldest_entries = next(iter(self._hits.items()))
            while oldest_entries and oldest_entries[0] <= cutoff:
                oldest_entries.popleft()
            self._hits.pop(oldest_key, None)

    def check(self, bucket: str, client_key: str, max_requests: int, window_seconds: int) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        key = (bucket, client_key)

        with self._lock:
            entries = self._hits.get(key)
            if entries is not None:
                while entries and entries[0] <= cutoff:
                    entries.popleft()
                if not entries:
                    self._hits.pop(key, None)
                    entries = None

            if entries is not None:
                if len(entries) >= max_requests:
                    retry_after = max(1, int(entries[0] + window_seconds - now) + 1)
                    self._hits.move_to_end(key)
                    raise HTTPException(
                        status_code=429,
                        detail="Rate limit exceeded. Please try again later.",
                        headers={"Retry-After": str(retry_after)},
                    )
                entries.append(now)
                self._hits.move_to_end(key)
            else:
                self._evict_if_needed(now, window_seconds)
                self._hits[key] = deque([now])

    def size(self) -> int:
        with self._lock:
            return len(self._hits)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


rate_limiter = SlidingWindowRateLimiter()


def make_rate_limit_dependency(bucket: str, max_requests: int, window_seconds: int = 60):
    def _limit(request: Request) -> None:
        # Prefer per-project or per-key bucketing when present so reverse proxies
        # do not collapse all tenants into one shared IP bucket.
        project_id = request.path_params.get("project_id")
        if project_id:
            client_key = f"proj:{project_id}"
        else:
            api_key = (request.headers.get("x-api-key") or "").strip()
            if api_key:
                client_key = f"key:{hashlib.sha256(api_key.encode('utf-8')).hexdigest()[:16]}"
            else:
                client_key = f"ip:{request.client.host if request.client else 'unknown'}"
        rate_limiter.check(bucket, client_key, max_requests, window_seconds)

    return _limit
