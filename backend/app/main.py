import json
import logging
import os
import secrets
import uuid
from contextlib import asynccontextmanager
from typing import Literal

from dotenv import load_dotenv
from fastapi import (
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from app.alerts import send_slack_failure_alert
from app.column_lineage import (
    ProjectColumnLineageResult,
    extract_project_column_lineage,
)
from app.db import (
    PoolExhaustedError,
    check_db_health,
    close_db_pool,
    ensure_v02_schema,
    get_db,
)
from app.parser import (
    InvalidArtifactError,
    PayloadTooLargeError,
    load_json_bytes,
    parse_manifest,
    parse_run_results,
)
from app.routers.read import router as read_router
from app.security import (
    get_authenticated_project,
    hash_key,
    make_rate_limit_dependency,
    require_admin_key,
    require_ingest_project,
    validate_slack_webhook_url,
)

load_dotenv()

MAX_UPLOAD_BYTES = int(os.getenv("MAX_UPLOAD_BYTES", str(10 * 1024 * 1024)))
_UPLOAD_CHUNK_SIZE = 64 * 1024

ENABLE_DOCS = os.getenv("ENABLE_DOCS", "false").lower() in {"1", "true", "yes"}
ENABLE_HSTS = os.getenv("ENABLE_HSTS", "false").lower() in {"1", "true", "yes"}


logger = logging.getLogger(__name__)


def _get_cors_origins() -> list[str]:
    raw = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:5173")
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        ensure_v02_schema()
    except Exception as exc:
        logger.warning("Skipping v0.2 startup schema check (DB not ready): %s", exc)
    yield
    close_db_pool()


app = FastAPI(
    title="dbt-pulse API",
    version="0.2.0",
    lifespan=lifespan,
    docs_url="/docs" if ENABLE_DOCS else None,
    redoc_url="/redoc" if ENABLE_DOCS else None,
    openapi_url="/openapi.json" if ENABLE_DOCS else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_get_cors_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-API-Key", "X-Admin-Key"],
)


@app.exception_handler(PoolExhaustedError)
async def handle_pool_exhausted(_request: Request, _exc: PoolExhaustedError):
    return JSONResponse(
        status_code=503,
        content={"detail": "Database temporarily busy. Please retry shortly."},
    )


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault(
        "Permissions-Policy", "geolocation=(), microphone=(), camera=()"
    )
    response.headers.setdefault("Cache-Control", "no-store")

    if not (ENABLE_DOCS and request.url.path in {"/docs", "/redoc", "/openapi.json"}):
        response.headers.setdefault(
            "Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'"
        )

    if ENABLE_HSTS or request.url.scheme == "https":
        response.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    return response


app.include_router(read_router)


async def read_upload_bounded(upload: UploadFile, max_bytes: int = MAX_UPLOAD_BYTES) -> bytes:
    """Read an uploaded file in chunks and reject payloads exceeding max_bytes."""
    buf = bytearray()
    while True:
        chunk = await upload.read(_UPLOAD_CHUNK_SIZE)
        if not chunk:
            break
        if len(buf) + len(chunk) > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded file '{upload.filename or 'artifact'}' exceeds {max_bytes} byte limit.",
            )
        buf.extend(chunk)
    return bytes(buf)


class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    slack_webhook_url: str | None = Field(default=None, max_length=512)

    @field_validator("name")
    @classmethod
    def _clean_name(cls, v: str) -> str:
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Project name must not be blank.")
        return cleaned

    @field_validator("slack_webhook_url")
    @classmethod
    def _check_webhook_url(cls, v: str | None) -> str | None:
        return validate_slack_webhook_url(v)


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    slack_webhook_url: str | None = Field(default=None, max_length=512)

    @field_validator("name")
    @classmethod
    def _clean_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = v.strip()
        if not cleaned:
            raise ValueError("Project name must not be blank.")
        return cleaned

    @field_validator("slack_webhook_url")
    @classmethod
    def _check_webhook_url(cls, v: str | None) -> str | None:
        return validate_slack_webhook_url(v)


class RotateKeysRequest(BaseModel):
    target: Literal["ingest", "read", "both"] = "both"


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/health/ready")
def health_ready():
    if not check_db_health():
        raise HTTPException(status_code=503, detail="Database unavailable.")
    return {"status": "ready"}


@app.get(
    "/v1/project",
    dependencies=[
        Depends(make_rate_limit_dependency("read", max_requests=300, window_seconds=60))
    ],
)
def get_current_project(project: dict = Depends(get_authenticated_project)):
    """Return metadata for the project associated with the provided X-API-Key."""
    return {
        "project_id": str(project["id"]),
        "name": project["name"],
        "scope": project.get("scope", "write"),
    }


@app.post(
    "/v1/projects",
    dependencies=[
        Depends(make_rate_limit_dependency("projects_create", max_requests=10, window_seconds=60)),
        Depends(require_admin_key),
    ],
)
def create_project(payload: ProjectCreate):
    raw_ingest_key = f"dbtp_{secrets.token_urlsafe(24)}"
    raw_read_key = f"dbtp_ro_{secrets.token_urlsafe(24)}"
    ingest_hash = hash_key(raw_ingest_key)
    read_hash = hash_key(raw_read_key)

    with get_db() as conn:
        row = conn.execute(
            """
            INSERT INTO projects (name, api_key_hash, read_key_hash, slack_webhook_url)
            VALUES (%s, %s, %s, %s)
            RETURNING id, name, created_at
            """,
            (payload.name, ingest_hash, read_hash, payload.slack_webhook_url),
        ).fetchone()
        conn.commit()

    return {
        "project_id": str(row["id"]),
        "name": row["name"],
        "api_key": raw_ingest_key,  # Write/ingest key (shown once)
        "read_api_key": raw_read_key,  # Read-only dashboard key (shown once)
    }


@app.patch(
    "/v1/projects/{project_id}",
    dependencies=[
        Depends(make_rate_limit_dependency("projects_admin", max_requests=30, window_seconds=60)),
        Depends(require_admin_key),
    ],
)
def update_project(project_id: uuid.UUID, payload: ProjectUpdate):
    updates: list[str] = []
    params: list = []

    if "name" in payload.model_fields_set and payload.name is not None:
        updates.append("name = %s")
        params.append(payload.name)
    if "slack_webhook_url" in payload.model_fields_set:
        updates.append("slack_webhook_url = %s")
        params.append(payload.slack_webhook_url)

    if not updates:
        raise HTTPException(status_code=400, detail="No fields provided to update.")

    params.append(project_id)
    with get_db() as conn:
        row = conn.execute(
            f"""
            UPDATE projects
            SET {", ".join(updates)}
            WHERE id = %s
            RETURNING id, name, (slack_webhook_url IS NOT NULL) AS slack_configured
            """,
            params,
        ).fetchone()
        conn.commit()

    if not row:
        raise HTTPException(status_code=404, detail="Project not found.")

    return {
        "project_id": str(row["id"]),
        "name": row["name"],
        "slack_configured": bool(row["slack_configured"]),
    }


@app.post(
    "/v1/projects/{project_id}/rotate-keys",
    dependencies=[
        Depends(make_rate_limit_dependency("projects_admin", max_requests=20, window_seconds=60)),
        Depends(require_admin_key),
    ],
)
def rotate_project_keys(
    project_id: uuid.UUID,
    payload: RotateKeysRequest = RotateKeysRequest(),
):
    updates: list[str] = []
    params: list = []
    response: dict[str, str] = {"project_id": str(project_id)}

    if payload.target in {"ingest", "both"}:
        new_ingest = f"dbtp_{secrets.token_urlsafe(24)}"
        updates.append("api_key_hash = %s")
        params.append(hash_key(new_ingest))
        response["api_key"] = new_ingest

    if payload.target in {"read", "both"}:
        new_read = f"dbtp_ro_{secrets.token_urlsafe(24)}"
        updates.append("read_key_hash = %s")
        params.append(hash_key(new_read))
        response["read_api_key"] = new_read

    params.append(project_id)
    with get_db() as conn:
        row = conn.execute(
            f"UPDATE projects SET {', '.join(updates)} WHERE id = %s RETURNING id",
            params,
        ).fetchone()
        conn.commit()

    if not row:
        raise HTTPException(status_code=404, detail="Project not found.")
    return response


@app.delete(
    "/v1/projects/{project_id}",
    dependencies=[
        Depends(make_rate_limit_dependency("projects_admin", max_requests=20, window_seconds=60)),
        Depends(require_admin_key),
    ],
)
def delete_project(project_id: uuid.UUID):
    with get_db() as conn:
        row = conn.execute(
            "DELETE FROM projects WHERE id = %s RETURNING id",
            (project_id,),
        ).fetchone()
        conn.commit()

    if not row:
        raise HTTPException(status_code=404, detail="Project not found.")
    return {"status": "deleted", "project_id": str(project_id)}


def _parse_and_store_artifacts(
    project_id: uuid.UUID,
    manifest_bytes: bytes | None,
    catalog_bytes: bytes | None,
    rr_bytes: bytes | None,
    prune: bool,
) -> tuple[int, str | None, int, dict | None, list[dict], int, int]:
    """Parse uploaded artifacts and persist them inside a single DB transaction (runs in threadpool)."""
    nodes: list[dict] = []
    run_summary: dict | None = None
    node_results: list[dict] = []
    cll_result: ProjectColumnLineageResult | None = None

    if manifest_bytes is not None:
        manifest_data = load_json_bytes(manifest_bytes)
        catalog_data = load_json_bytes(catalog_bytes) if catalog_bytes is not None else None
        nodes = parse_manifest(manifest_data, catalog_data)
        try:
            cll_result = extract_project_column_lineage(manifest_data, catalog_data)
        except Exception as exc:
            logger.warning("Column lineage extraction failed unexpectedly: %s", exc)
            cll_result = None

    if rr_bytes is not None:
        rr_data = load_json_bytes(rr_bytes)
        run_summary, node_results = parse_run_results(rr_data)

    nodes_upserted = 0
    results_inserted = 0
    cll_edges_inserted = 0
    cll_warnings_count = 0
    run_id: str | None = None

    with get_db() as conn:
        # 1. Ingest manifest.json (+ optional catalog.json)
        if manifest_bytes is not None and nodes:
            with conn.cursor() as cur:
                cur.executemany(
                    """
                    INSERT INTO catalog_nodes (
                        project_id, unique_id, resource_type, name, package_name,
                        database_name, schema_name, description, compiled_code,
                        columns, parents, children, updated_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, NOW())
                    ON CONFLICT (project_id, unique_id) DO UPDATE SET
                        resource_type = EXCLUDED.resource_type,
                        name = EXCLUDED.name,
                        package_name = EXCLUDED.package_name,
                        database_name = EXCLUDED.database_name,
                        schema_name = EXCLUDED.schema_name,
                        description = EXCLUDED.description,
                        compiled_code = EXCLUDED.compiled_code,
                        columns = EXCLUDED.columns,
                        parents = EXCLUDED.parents,
                        children = EXCLUDED.children,
                        updated_at = NOW()
                    """,
                    [
                        (
                            project_id,
                            n["unique_id"],
                            n["resource_type"],
                            n["name"],
                            n["package_name"],
                            n["database_name"],
                            n["schema_name"],
                            n["description"],
                            n["compiled_code"],
                            json.dumps(n["columns"]),
                            n["parents"],
                            n["children"],
                        )
                        for n in nodes
                    ],
                )
            if prune:
                active_ids = [n["unique_id"] for n in nodes]
                conn.execute(
                    """
                    DELETE FROM catalog_nodes
                    WHERE project_id = %s AND NOT (unique_id = ANY(%s))
                    """,
                    (project_id, active_ids),
                )
            nodes_upserted = len(nodes)

        # 1b. Cleanly replace column-level lineage edges & statuses in the same transaction
        if manifest_bytes is not None and cll_result is not None:
            if prune:
                conn.execute(
                    "DELETE FROM column_lineage_edges WHERE project_id = %s",
                    (project_id,),
                )
                conn.execute(
                    "DELETE FROM column_lineage_status WHERE project_id = %s",
                    (project_id,),
                )
            else:
                target_ids = sorted(
                    {st.unique_id for st in cll_result.statuses}
                    | {e.target_node_id for e in cll_result.edges}
                )
                if target_ids:
                    conn.execute(
                        """
                        DELETE FROM column_lineage_edges
                        WHERE project_id = %s AND target_node_id = ANY(%s)
                        """,
                        (project_id, target_ids),
                    )
                    conn.execute(
                        """
                        DELETE FROM column_lineage_status
                        WHERE project_id = %s AND unique_id = ANY(%s)
                        """,
                        (project_id, target_ids),
                    )

            if cll_result.edges:
                with conn.cursor() as cur:
                    cur.executemany(
                        """
                        INSERT INTO column_lineage_edges (
                            project_id, source_node_id, source_column,
                            target_node_id, target_column,
                            transformation_type, expression
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s)
                        """,
                        [
                            (
                                project_id,
                                e.source_node_id,
                                e.source_column,
                                e.target_node_id,
                                e.target_column,
                                e.transformation_type,
                                e.expression,
                            )
                            for e in cll_result.edges
                        ],
                    )
                cll_edges_inserted = len(cll_result.edges)

            if cll_result.statuses:
                with conn.cursor() as cur:
                    cur.executemany(
                        """
                        INSERT INTO column_lineage_status (
                            project_id, unique_id, dialect, status,
                            warning_code, warning_message, column_warnings, updated_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, NOW())
                        ON CONFLICT (project_id, unique_id) DO UPDATE SET
                            dialect = EXCLUDED.dialect,
                            status = EXCLUDED.status,
                            warning_code = EXCLUDED.warning_code,
                            warning_message = EXCLUDED.warning_message,
                            column_warnings = EXCLUDED.column_warnings,
                            updated_at = NOW()
                        """,
                        [
                            (
                                project_id,
                                st.unique_id,
                                st.dialect,
                                st.status,
                                st.warning_code,
                                st.warning_message,
                                json.dumps(st.column_warnings),
                            )
                            for st in cll_result.statuses
                        ],
                    )
                cll_warnings_count = sum(
                    1 for st in cll_result.statuses if st.status != "complete"
                )

        # 2. Ingest run_results.json
        if run_summary:
            run_row = conn.execute(
                """
                INSERT INTO runs (
                    project_id, invocation_id, dbt_version, command,
                    elapsed_time, status, generated_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (project_id, invocation_id) DO UPDATE SET
                    dbt_version = EXCLUDED.dbt_version,
                    command = EXCLUDED.command,
                    elapsed_time = EXCLUDED.elapsed_time,
                    status = EXCLUDED.status,
                    generated_at = EXCLUDED.generated_at
                RETURNING id
                """,
                (
                    project_id,
                    run_summary["invocation_id"],
                    run_summary["dbt_version"],
                    run_summary["command"],
                    run_summary["elapsed_time"],
                    run_summary["status"],
                    run_summary["generated_at"],
                ),
            ).fetchone()
            run_id = str(run_row["id"])

            # Replace node results if this invocation_id is re-uploaded
            conn.execute("DELETE FROM run_results WHERE run_id = %s", (run_id,))
            if node_results:
                with conn.cursor() as cur:
                    cur.executemany(
                        """
                        INSERT INTO run_results (
                            run_id, unique_id, status, execution_time, message, rows_affected
                        )
                        VALUES (%s, %s, %s, %s, %s, %s)
                        """,
                        [
                            (
                                run_id,
                                r["unique_id"],
                                r["status"],
                                r["execution_time"],
                                r["message"],
                                r["rows_affected"],
                            )
                            for r in node_results
                        ],
                    )
            results_inserted = len(node_results)

        conn.commit()

    return (
        nodes_upserted,
        run_id,
        results_inserted,
        run_summary,
        node_results,
        cll_edges_inserted,
        cll_warnings_count,
    )


@app.post(
    "/v1/ingest",
    dependencies=[
        Depends(make_rate_limit_dependency("ingest", max_requests=60, window_seconds=60)),
    ],
)
async def ingest_artifacts(
    background_tasks: BackgroundTasks,
    project: dict = Depends(require_ingest_project),
    manifest: UploadFile | None = File(default=None),
    run_results: UploadFile | None = File(default=None),
    catalog: UploadFile | None = File(default=None),
    prune: bool = Query(
        default=True,
        description="Remove catalog nodes absent from the uploaded manifest (set false for partial/slim uploads).",
    ),
):
    if not manifest and not run_results:
        raise HTTPException(
            status_code=400, detail="Provide at least manifest or run_results."
        )
    if catalog and not manifest:
        raise HTTPException(
            status_code=400,
            detail="catalog.json must be uploaded together with manifest.json.",
        )

    manifest_bytes = await read_upload_bounded(manifest) if manifest else None
    catalog_bytes = await read_upload_bounded(catalog) if catalog else None
    rr_bytes = await read_upload_bounded(run_results) if run_results else None

    try:
        (
            nodes_upserted,
            run_id,
            results_inserted,
            run_summary,
            node_results,
            cll_edges_inserted,
            cll_warnings_count,
        ) = await run_in_threadpool(
            _parse_and_store_artifacts,
            project["id"],
            manifest_bytes,
            catalog_bytes,
            rr_bytes,
            prune,
        )
    except PayloadTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except InvalidArtifactError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Fire Slack alert asynchronously after DB commit
    if run_summary and project["slack_webhook_url"]:
        failed = [r for r in node_results if r["status"] in {"error", "fail"}]
        if failed:
            background_tasks.add_task(
                send_slack_failure_alert,
                project["slack_webhook_url"],
                project["name"],
                run_summary,
                failed,
            )

    return {
        "status": "ingested",
        "nodes_upserted": nodes_upserted,
        "run_id": run_id,
        "results_inserted": results_inserted,
        "column_lineage_edges": cll_edges_inserted,
        "column_lineage_warnings": cll_warnings_count,
    }
