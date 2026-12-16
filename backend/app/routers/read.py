import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query

from app.db import get_db
from app.security import make_rate_limit_dependency, require_project_access

ResourceType = Literal["model", "source", "seed", "snapshot", "test"]

router = APIRouter(
    prefix="/v1/projects/{project_id}",
    tags=["read"],
    dependencies=[
        Depends(make_rate_limit_dependency("read", max_requests=300, window_seconds=60)),
        Depends(require_project_access),
    ],
)


@router.get("/catalog")
def list_catalog(
    project_id: uuid.UUID,
    q: str | None = Query(default=None, max_length=200, description="Full-text search query"),
    resource_type: ResourceType | None = Query(
        default=None, description="Filter by model, source, seed, snapshot, or test"
    ),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
):
    with get_db() as conn:
        conditions = ["project_id = %s"]
        where_params: list = [project_id]

        if resource_type:
            conditions.append("resource_type = %s")
            where_params.append(resource_type)

        order_params: list = []
        if q and q.strip():
            conditions.append("search_vector @@ plainto_tsquery('english', %s)")
            where_params.append(q.strip())
            order_by = "ts_rank(search_vector, plainto_tsquery('english', %s)) DESC, name ASC"
            order_params.append(q.strip())
        else:
            order_by = "resource_type ASC, name ASC"

        where_clause = " AND ".join(conditions)
        total_row = conn.execute(
            f"SELECT COUNT(*) AS total FROM catalog_nodes WHERE {where_clause}",
            where_params,
        ).fetchone()
        total = int(total_row["total"]) if total_row else 0

        sql = f"""
            SELECT unique_id, resource_type, name, package_name,
                   database_name, schema_name, description,
                   array_length(parents, 1) AS parent_count,
                   array_length(children, 1) AS child_count,
                   updated_at
            FROM catalog_nodes
            WHERE {where_clause}
            ORDER BY {order_by}
            LIMIT %s OFFSET %s
        """
        rows = conn.execute(sql, [*where_params, *order_params, limit, offset]).fetchall()

    return {"items": rows, "count": len(rows), "total": total}


@router.get("/lineage")
def get_lineage_graph(project_id: uuid.UUID):
    """Return lightweight lineage metadata (parents & children) for all nodes in one query."""
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT unique_id, resource_type, name, database_name, schema_name,
                   description, parents, children
            FROM catalog_nodes
            WHERE project_id = %s
            ORDER BY resource_type ASC, name ASC
            """,
            (project_id,),
        ).fetchall()

    return {"nodes": rows, "count": len(rows)}


@router.get("/nodes/{unique_id}")
def get_node_detail(project_id: uuid.UUID, unique_id: str):
    with get_db() as conn:
        node = conn.execute(
            """
            SELECT unique_id, resource_type, name, package_name,
                   database_name, schema_name, description, compiled_code,
                   columns, parents, children, updated_at
            FROM catalog_nodes
            WHERE project_id = %s AND unique_id = %s
            """,
            (project_id, unique_id),
        ).fetchone()

        if not node:
            raise HTTPException(status_code=404, detail="Node not found.")

        recent_runs = conn.execute(
            """
            SELECT r.id AS run_id, r.invocation_id, r.command, r.generated_at,
                   rr.status, rr.execution_time, rr.message, rr.rows_affected
            FROM run_results rr
            JOIN runs r ON r.id = rr.run_id
            WHERE r.project_id = %s AND rr.unique_id = %s
            ORDER BY r.generated_at DESC
            LIMIT 10
            """,
            (project_id, unique_id),
        ).fetchall()

    return {"node": node, "recent_runs": recent_runs}


@router.get("/runs")
def list_runs(project_id: uuid.UUID, limit: int = Query(default=20, ge=1, le=100)):
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT r.id, r.invocation_id, r.dbt_version, r.command,
                   r.elapsed_time, r.status, r.generated_at,
                   COUNT(rr.id) AS total_nodes,
                   COUNT(rr.id) FILTER (WHERE rr.status IN ('success', 'pass')) AS passed_nodes,
                   COUNT(rr.id) FILTER (WHERE rr.status IN ('error', 'fail')) AS failed_nodes,
                   COUNT(rr.id) FILTER (WHERE rr.status = 'warn') AS warn_nodes,
                   COUNT(rr.id) FILTER (WHERE rr.status = 'skipped') AS skipped_nodes
            FROM runs r
            LEFT JOIN run_results rr ON rr.run_id = r.id
            WHERE r.project_id = %s
            GROUP BY r.id
            ORDER BY r.generated_at DESC
            LIMIT %s
            """,
            (project_id, limit),
        ).fetchall()

    return {"runs": rows, "count": len(rows)}


@router.get("/runs/{run_id}")
def get_run_detail(project_id: uuid.UUID, run_id: uuid.UUID):
    with get_db() as conn:
        run = conn.execute(
            "SELECT * FROM runs WHERE id = %s AND project_id = %s",
            (run_id, project_id),
        ).fetchone()
        if not run:
            raise HTTPException(status_code=404, detail="Run not found.")

        results = conn.execute(
            """
            SELECT unique_id, status, execution_time, message, rows_affected
            FROM run_results
            WHERE run_id = %s
            ORDER BY
                CASE WHEN status IN ('error', 'fail') THEN 0 ELSE 1 END,
                execution_time DESC NULLS LAST
            """,
            (run_id,),
        ).fetchall()

    return {"run": run, "results": results}
