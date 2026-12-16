import gzip
import io
import json
import os
import uuid
import zlib
from datetime import datetime
from typing import Any

from dotenv import load_dotenv

load_dotenv()

MAX_DECOMPRESSED_BYTES = int(os.getenv("MAX_DECOMPRESSED_BYTES", str(50 * 1024 * 1024)))
MAX_NODES_PER_INGEST = int(os.getenv("MAX_NODES_PER_INGEST", "20000"))
MAX_RESULTS_PER_INGEST = int(os.getenv("MAX_RESULTS_PER_INGEST", "20000"))
MAX_UNIQUE_ID_LENGTH = 512
MAX_NAME_LENGTH = 512
MAX_MESSAGE_LENGTH = 16_384
_GZIP_CHUNK_SIZE = 64 * 1024


class InvalidArtifactError(ValueError):
    """Raised when an uploaded dbt artifact is malformed."""


class PayloadTooLargeError(ValueError):
    """Raised when an uploaded or decompressed payload exceeds safety limits."""


def _decompress_gzip_bounded(raw: bytes, max_bytes: int) -> bytes:
    """Decompress gzip bytes while enforcing a strict maximum output size."""
    out = bytearray()
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(raw), mode="rb") as gz:
            while True:
                chunk = gz.read(_GZIP_CHUNK_SIZE)
                if not chunk:
                    break
                if len(out) + len(chunk) > max_bytes:
                    raise PayloadTooLargeError(
                        f"Decompressed payload exceeds maximum allowed size of {max_bytes} bytes."
                    )
                out.extend(chunk)
    except PayloadTooLargeError:
        raise
    except (gzip.BadGzipFile, EOFError, OSError, zlib.error) as exc:
        raise InvalidArtifactError(f"Invalid gzip archive: {exc}") from exc
    return bytes(out)


def load_json_bytes(
    raw: bytes,
    max_decompressed_bytes: int = MAX_DECOMPRESSED_BYTES,
) -> dict[str, Any]:
    """Decode plain or gzip-compressed JSON bytes with size, depth, and type checks."""
    if raw[:2] == b"\x1f\x8b":  # gzip magic number
        raw = _decompress_gzip_bounded(raw, max_decompressed_bytes)
    elif len(raw) > max_decompressed_bytes:
        raise PayloadTooLargeError(
            f"Payload exceeds maximum allowed size of {max_decompressed_bytes} bytes."
        )

    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise InvalidArtifactError("Artifact must be valid UTF-8 encoded JSON.") from exc

    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise InvalidArtifactError(f"Malformed JSON artifact: {exc.msg}") from exc
    except RecursionError as exc:
        raise InvalidArtifactError("Artifact JSON exceeds maximum nesting depth.") from exc

    if not isinstance(parsed, dict):
        raise InvalidArtifactError("Artifact JSON root must be an object.")
    return parsed


def _require_dict(obj: Any, field_name: str) -> dict[str, Any]:
    if obj is None:
        return {}
    if not isinstance(obj, dict):
        raise InvalidArtifactError(f"Field '{field_name}' must be a JSON object.")
    return obj


def _as_str_list(val: Any) -> list[str]:
    if not isinstance(val, list):
        return []
    return [str(item)[:MAX_UNIQUE_ID_LENGTH] for item in val if isinstance(item, str)]


def _as_optional_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return float(val)
    return None


def _as_optional_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val
    return None


def parse_manifest(
    manifest: dict[str, Any], catalog: dict[str, Any] | None = None
) -> list[dict[str, Any]]:
    """Extract models, sources, seeds, snapshots, and tests with lineage."""
    parent_map = _require_dict(manifest.get("parent_map"), "parent_map")
    child_map = _require_dict(manifest.get("child_map"), "child_map")

    # Optional catalog.json lookup for actual warehouse column types
    catalog_nodes: dict[str, Any] = {}
    if catalog is not None:
        catalog_nodes.update(_require_dict(catalog.get("nodes"), "catalog.nodes"))
        catalog_nodes.update(_require_dict(catalog.get("sources"), "catalog.sources"))

    combined: dict[str, Any] = {}
    combined.update(_require_dict(manifest.get("nodes"), "nodes"))
    combined.update(_require_dict(manifest.get("sources"), "sources"))

    if len(combined) > MAX_NODES_PER_INGEST:
        raise PayloadTooLargeError(
            f"Manifest exceeds maximum allowed node count ({MAX_NODES_PER_INGEST})."
        )

    parsed = []
    for unique_id, node in combined.items():
        if not isinstance(unique_id, str) or not isinstance(node, dict):
            continue
        resource_type = node.get("resource_type")
        if resource_type not in {"model", "source", "seed", "snapshot", "test"}:
            continue

        # Merge manifest columns with catalog column types case-insensitively
        # (prevents duplicate columns on uppercase warehouses like Snowflake).
        raw_columns = node.get("columns")
        columns: dict[str, Any] = dict(raw_columns) if isinstance(raw_columns, dict) else {}
        lower_to_key = {k.lower(): k for k in columns if isinstance(k, str)}

        cat_node = catalog_nodes.get(unique_id)
        cat_cols = cat_node.get("columns", {}) if isinstance(cat_node, dict) else {}
        if isinstance(cat_cols, dict):
            for col_name, col_meta in cat_cols.items():
                if not isinstance(col_name, str) or not isinstance(col_meta, dict):
                    continue
                lower_name = col_name.lower()
                matched_key = lower_to_key.get(lower_name)
                existing = columns.pop(matched_key, {}) if matched_key is not None else {}
                if not isinstance(existing, dict):
                    existing = {}
                canonical_name = matched_key if matched_key is not None else col_name
                columns[canonical_name] = {
                    "name": canonical_name,
                    "type": col_meta.get("type"),
                    "description": existing.get("description", ""),
                }
                lower_to_key[lower_name] = canonical_name

        compiled = node.get("compiled_code") or node.get("raw_code")
        parsed.append(
            {
                "unique_id": unique_id[:MAX_UNIQUE_ID_LENGTH],
                "resource_type": resource_type,
                "name": str(node.get("name") or "")[:MAX_NAME_LENGTH],
                "package_name": str(node["package_name"])[:MAX_NAME_LENGTH]
                if node.get("package_name") is not None
                else None,
                "database_name": str(node["database"])[:MAX_NAME_LENGTH]
                if node.get("database") is not None
                else None,
                "schema_name": str(node["schema"])[:MAX_NAME_LENGTH]
                if node.get("schema") is not None
                else None,
                "description": str(node.get("description") or ""),
                "compiled_code": str(compiled) if compiled is not None else None,
                "columns": columns,
                "parents": _as_str_list(parent_map.get(unique_id)),
                "children": _as_str_list(child_map.get(unique_id)),
            }
        )
    return parsed


def parse_run_results(run_results: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Extract run summary metadata and per-node execution results."""
    meta = _require_dict(run_results.get("metadata"), "metadata")
    args = _require_dict(run_results.get("args"), "args")
    raw_results = run_results.get("results", [])
    if not isinstance(raw_results, list):
        raise InvalidArtifactError("Field 'results' must be a JSON array.")
    if len(raw_results) > MAX_RESULTS_PER_INGEST:
        raise PayloadTooLargeError(
            f"run_results exceeds maximum allowed result count ({MAX_RESULTS_PER_INGEST})."
        )

    generated_at = meta.get("generated_at")
    if not isinstance(generated_at, str) or not generated_at.strip():
        raise InvalidArtifactError("run_results.metadata.generated_at is required.")
    try:
        datetime.fromisoformat(generated_at.replace("Z", "+00:00"))
    except ValueError as exc:
        raise InvalidArtifactError(
            "run_results.metadata.generated_at must be a valid ISO-8601 timestamp."
        ) from exc

    statuses = {r.get("status") for r in raw_results if isinstance(r, dict)}
    if statuses & {"error", "fail"}:
        overall_status = "error"
    elif "warn" in statuses:
        overall_status = "warn"
    else:
        overall_status = "success"

    raw_invocation = meta.get("invocation_id")
    invocation_id = (
        str(raw_invocation).strip()[:MAX_NAME_LENGTH]
        if raw_invocation is not None and str(raw_invocation).strip()
        else f"inv-{uuid.uuid4().hex[:12]}"
    )

    command = args.get("which") or args.get("invocation_command")
    run_summary = {
        "invocation_id": invocation_id,
        "dbt_version": str(meta["dbt_version"])[:64] if meta.get("dbt_version") is not None else None,
        "command": str(command)[:64] if command is not None else None,
        "elapsed_time": _as_optional_float(run_results.get("elapsed_time")),
        "status": overall_status,
        "generated_at": generated_at,
    }

    node_results = []
    for r in raw_results:
        if not isinstance(r, dict):
            continue
        adapter_resp = r.get("adapter_response")
        if not isinstance(adapter_resp, dict):
            adapter_resp = {}
        raw_msg = r.get("message")
        node_results.append(
            {
                "unique_id": str(r.get("unique_id") or "")[:MAX_UNIQUE_ID_LENGTH],
                "status": str(r.get("status") or "unknown")[:64],
                "execution_time": _as_optional_float(r.get("execution_time")),
                "message": str(raw_msg)[:MAX_MESSAGE_LENGTH] if raw_msg is not None else None,
                "rows_affected": _as_optional_int(adapter_resp.get("rows_affected")),
            }
        )

    return run_summary, node_results
