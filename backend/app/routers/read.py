import uuid
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Query

from app.db import get_db
from app.security import make_rate_limit_dependency, require_project_access

ResourceType = Literal["model", "source", "seed", "snapshot", "test"]
LineageDirection = Literal["both", "upstream", "downstream"]

MAX_LINEAGE_EDGES = 500
MAX_RECURSIVE_SCAN_ROWS = 2000
MAX_INHERITED_DEPTH = 15

_TRANSFORMATION_PRIORITY = {
    "derived": 5,
    "renamed": 4,
    "passthrough": 3,
    "source": 2,
    "unknown": 1,
}

router = APIRouter(
    prefix="/v1/projects/{project_id}",
    tags=["read"],
    dependencies=[
        Depends(make_rate_limit_dependency("read", max_requests=300, window_seconds=60)),
        Depends(require_project_access),
    ],
)


def _short_name(unique_id: str) -> str:
    parts = unique_id.split(".")
    return parts[-1] if parts else unique_id


def _lookup_column_meta(
    columns_map: dict[str, Any] | None,
    column_name: str,
) -> tuple[str, dict[str, Any]]:
    """Case-insensitively find canonical column name & metadata in a node's columns JSON."""
    if not isinstance(columns_map, dict):
        return column_name, {}
    target_lower = column_name.lower()
    for key, val in columns_map.items():
        if isinstance(key, str) and key.lower() == target_lower:
            return key, val if isinstance(val, dict) else {}
    return column_name, {}


def _lookup_column_warning(
    column_warnings: dict[str, Any] | None,
    column_name: str,
) -> dict[str, str] | None:
    if not isinstance(column_warnings, dict):
        return None
    target_lower = column_name.lower()
    for key, val in column_warnings.items():
        if isinstance(key, str) and key.lower() == target_lower and isinstance(val, dict):
            code = str(val.get("code") or "partial_lineage")
            message = str(val.get("message") or "")
            if message:
                return {"code": code, "message": message}
    return None


def _pick_higher_priority_transform(current: str | None, candidate: str) -> str:
    if not current:
        return candidate
    if _TRANSFORMATION_PRIORITY.get(candidate, 0) > _TRANSFORMATION_PRIORITY.get(current, 0):
        return candidate
    return current


def _fetch_batched_inherited_descriptions(
    conn: Any,
    project_id: uuid.UUID,
    target_node_id: str,
    undocumented_columns_lower: list[str],
    max_depth: int = MAX_INHERITED_DEPTH,
) -> dict[str, dict[str, Any]]:
    """Resolve nearest documented upstream column for all undocumented columns in one batched CTE."""
    if not undocumented_columns_lower:
        return {}

    rows = conn.execute(
        """
        WITH RECURSIVE upstream_walk AS (
            SELECT
                lower(e.target_column) AS root_col_lower,
                e.source_node_id,
                e.source_column,
                1 AS depth,
                ARRAY[
                    lower(e.target_node_id) || '::' || lower(e.target_column),
                    lower(e.source_node_id) || '::' || lower(e.source_column)
                ] AS path
            FROM column_lineage_edges e
            WHERE e.project_id = %s
              AND e.target_node_id = %s
              AND lower(e.target_column) = ANY(%s)
              AND e.source_node_id IS NOT NULL
              AND e.source_column IS NOT NULL

            UNION ALL

            SELECT
                u.root_col_lower,
                e.source_node_id,
                e.source_column,
                u.depth + 1 AS depth,
                u.path || (lower(e.source_node_id) || '::' || lower(e.source_column))
            FROM upstream_walk u
            JOIN column_lineage_edges e
              ON e.project_id = %s
             AND e.target_node_id = u.source_node_id
             AND lower(e.target_column) = lower(u.source_column)
            WHERE e.source_node_id IS NOT NULL
              AND e.source_column IS NOT NULL
              AND u.depth < %s
              AND NOT ((lower(e.source_node_id) || '::' || lower(e.source_column)) = ANY(u.path))
        ),
        bounded_walk AS (
            SELECT root_col_lower, source_node_id, source_column, depth
            FROM upstream_walk
            LIMIT %s
        ),
        resolved AS (
            SELECT
                w.root_col_lower,
                w.source_node_id,
                cn.name AS source_node_name,
                col_entry.key AS matched_column,
                BTRIM(col_entry.value ->> 'description') AS inherited_description,
                w.depth
            FROM bounded_walk w
            JOIN catalog_nodes cn
              ON cn.project_id = %s
             AND cn.unique_id = w.source_node_id
            CROSS JOIN LATERAL jsonb_each(cn.columns) AS col_entry(key, value)
            WHERE lower(col_entry.key) = lower(w.source_column)
              AND NULLIF(BTRIM(COALESCE(col_entry.value ->> 'description', '')), '') IS NOT NULL
        )
        SELECT DISTINCT ON (root_col_lower)
            root_col_lower,
            source_node_id,
            source_node_name,
            matched_column,
            inherited_description,
            depth
        FROM resolved
        ORDER BY root_col_lower, depth ASC, source_node_id ASC, matched_column ASC
        """,
        (
            project_id,
            target_node_id,
            undocumented_columns_lower,
            project_id,
            max_depth,
            MAX_RECURSIVE_SCAN_ROWS,
            project_id,
        ),
    ).fetchall()

    result: dict[str, dict[str, Any]] = {}
    for row in rows:
        result[str(row["root_col_lower"])] = {
            "inherited_description": row["inherited_description"],
            "inherited_from_node": row["source_node_id"],
            "inherited_from_node_name": row["source_node_name"] or _short_name(row["source_node_id"]),
            "inherited_from_column": row["matched_column"],
        }
    return result


def _dedupe_and_cap_edges(
    rows: list[dict[str, Any]],
    max_edges: int = MAX_LINEAGE_EDGES,
    scan_limit: int = MAX_RECURSIVE_SCAN_ROWS,
) -> tuple[list[dict[str, Any]], bool]:
    """Deduplicate diamond-DAG edges (keeping shallowest depth) and enforce max edge cap."""
    truncated = len(rows) >= scan_limit
    best_by_key: dict[tuple[str | None, str | None, str, str], dict[str, Any]] = {}

    for row in rows:
        src_node = row.get("source_node_id")
        src_col = row.get("source_column")
        tgt_node = row["target_node_id"]
        tgt_col = row["target_column"]
        key = (
            src_node,
            src_col.lower() if isinstance(src_col, str) else None,
            tgt_node,
            tgt_col.lower(),
        )
        existing = best_by_key.get(key)
        if existing is None or int(row["depth"]) < int(existing["depth"]):
            best_by_key[key] = row

    ordered = sorted(
        best_by_key.values(),
        key=lambda r: (
            int(r["depth"]),
            str(r.get("source_node_id") or ""),
            str(r.get("source_column") or "").lower(),
            str(r["target_node_id"]),
            str(r["target_column"]).lower(),
        ),
    )
    if len(ordered) > max_edges:
        truncated = True
        ordered = ordered[:max_edges]
    return ordered, truncated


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

        status_row = conn.execute(
            """
            SELECT status, dialect, warning_code, warning_message, column_warnings
            FROM column_lineage_status
            WHERE project_id = %s AND unique_id = %s
            """,
            (project_id, unique_id),
        ).fetchone()

        incoming_edges = conn.execute(
            """
            SELECT source_node_id, source_column, target_column, transformation_type, expression
            FROM column_lineage_edges
            WHERE project_id = %s AND target_node_id = %s
            """,
            (project_id, unique_id),
        ).fetchall()

        outgoing_counts = conn.execute(
            """
            SELECT lower(source_column) AS col_lower, COUNT(*) AS downstream_count
            FROM column_lineage_edges
            WHERE project_id = %s AND source_node_id = %s AND source_column IS NOT NULL
            GROUP BY lower(source_column)
            """,
            (project_id, unique_id),
        ).fetchall()

        node_columns = node.get("columns") if isinstance(node.get("columns"), dict) else {}
        col_warnings = (
            status_row.get("column_warnings")
            if status_row and isinstance(status_row.get("column_warnings"), dict)
            else {}
        )

        # Build canonical column name index (catalog/manifest columns + any SQLGlot-discovered columns)
        lower_to_canonical: dict[str, str] = {}
        for col_key in node_columns:
            if isinstance(col_key, str):
                lower_to_canonical[col_key.lower()] = col_key
        for edge in incoming_edges:
            t_col = edge.get("target_column")
            if isinstance(t_col, str) and t_col.lower() not in lower_to_canonical:
                lower_to_canonical[t_col.lower()] = t_col

        downstream_by_lower = {
            str(r["col_lower"]): int(r["downstream_count"])
            for r in outgoing_counts
            if r.get("col_lower") is not None
        }

        # Identify all undocumented columns and resolve inherited descriptions in ONE batched CTE
        undocumented_lower: list[str] = []
        for col_lower, canonical_name in lower_to_canonical.items():
            meta = node_columns.get(canonical_name)
            desc = (
                str(meta.get("description") or "").strip()
                if isinstance(meta, dict)
                else ""
            )
            if not desc:
                undocumented_lower.append(col_lower)

        inherited_map = _fetch_batched_inherited_descriptions(
            conn=conn,
            project_id=project_id,
            target_node_id=unique_id,
            undocumented_columns_lower=undocumented_lower,
        )

        summary_by_lower: dict[str, dict[str, Any]] = {}
        for col_lower, canonical_name in lower_to_canonical.items():
            inherited = inherited_map.get(col_lower)
            summary_by_lower[col_lower] = {
                "canonical": canonical_name,
                "transformation_type": None,
                "expression": None,
                "upstream_count": 0,
                "downstream_count": downstream_by_lower.get(col_lower, 0),
                "warning": _lookup_column_warning(col_warnings, canonical_name),
                "inherited_description": inherited["inherited_description"] if inherited else None,
                "inherited_from_node": inherited["inherited_from_node"] if inherited else None,
                "inherited_from_node_name": (
                    inherited["inherited_from_node_name"] if inherited else None
                ),
                "inherited_from_column": inherited["inherited_from_column"] if inherited else None,
            }

        for edge in incoming_edges:
            t_col = edge.get("target_column")
            if not isinstance(t_col, str):
                continue
            entry = summary_by_lower.get(t_col.lower())
            if entry is None:
                continue
            entry["transformation_type"] = _pick_higher_priority_transform(
                entry["transformation_type"],
                str(edge["transformation_type"]),
            )
            if edge.get("expression") and not entry["expression"]:
                entry["expression"] = edge["expression"]
            if edge.get("source_node_id") is not None:
                entry["upstream_count"] += 1

        column_lineage_summary: dict[str, dict[str, Any]] = {}
        for col_lower, entry in summary_by_lower.items():
            has_any_cll = (
                entry["transformation_type"] is not None
                or entry["downstream_count"] > 0
                or entry["warning"] is not None
                or entry["inherited_description"] is not None
            )
            if not has_any_cll:
                continue
            t_type = entry["transformation_type"]
            if t_type is None:
                t_type = "source" if node.get("resource_type") in {"source", "seed"} else "unknown"
            column_lineage_summary[entry["canonical"]] = {
                "transformation_type": t_type,
                "expression": entry["expression"],
                "upstream_count": entry["upstream_count"],
                "downstream_count": entry["downstream_count"],
                "warning": entry["warning"],
                "inherited_description": entry["inherited_description"],
                "inherited_from_node": entry["inherited_from_node"],
                "inherited_from_node_name": entry["inherited_from_node_name"],
                "inherited_from_column": entry["inherited_from_column"],
            }

        column_lineage_status = (
            {
                "status": status_row["status"],
                "dialect": status_row["dialect"],
                "warning_code": status_row["warning_code"],
                "warning_message": status_row["warning_message"],
                "column_warnings": col_warnings,
            }
            if status_row
            else None
        )

    return {
        "node": node,
        "recent_runs": recent_runs,
        "column_lineage_status": column_lineage_status,
        "column_lineage_summary": column_lineage_summary,
    }


@router.get("/nodes/{unique_id}/columns/{column_name}/lineage")
def get_column_lineage(
    project_id: uuid.UUID,
    unique_id: str,
    column_name: str = Path(..., min_length=1, max_length=256),
    direction: LineageDirection = Query(default="both"),
    max_depth: int = Query(default=10, ge=1, le=25),
):
    """Compute multi-hop upstream and downstream column lineage via PostgreSQL WITH RECURSIVE."""
    with get_db() as conn:
        node = conn.execute(
            """
            SELECT unique_id, resource_type, name, database_name, schema_name, columns
            FROM catalog_nodes
            WHERE project_id = %s AND unique_id = %s
            """,
            (project_id, unique_id),
        ).fetchone()
        if not node:
            raise HTTPException(status_code=404, detail="Node not found.")

        status_row = conn.execute(
            """
            SELECT status, dialect, warning_code, warning_message, column_warnings
            FROM column_lineage_status
            WHERE project_id = %s AND unique_id = %s
            """,
            (project_id, unique_id),
        ).fetchone()

        direct_incoming = conn.execute(
            """
            SELECT source_node_id, source_column, target_column, transformation_type, expression
            FROM column_lineage_edges
            WHERE project_id = %s
              AND target_node_id = %s
              AND lower(target_column) = lower(%s)
            """,
            (project_id, unique_id, column_name),
        ).fetchall()

        upstream_raw: list[dict[str, Any]] = []
        downstream_raw: list[dict[str, Any]] = []

        if direction in {"both", "upstream"}:
            upstream_raw = conn.execute(
                """
                WITH RECURSIVE up_lineage AS (
                    SELECT
                        e.source_node_id,
                        e.source_column,
                        e.target_node_id,
                        e.target_column,
                        e.transformation_type,
                        e.expression,
                        1 AS depth,
                        ARRAY[
                            lower(e.target_node_id) || '::' || lower(e.target_column),
                            lower(e.source_node_id) || '::' || lower(e.source_column)
                        ] AS path
                    FROM column_lineage_edges e
                    WHERE e.project_id = %s
                      AND e.target_node_id = %s
                      AND lower(e.target_column) = lower(%s)
                      AND e.source_node_id IS NOT NULL
                      AND e.source_column IS NOT NULL

                    UNION ALL

                    SELECT
                        e.source_node_id,
                        e.source_column,
                        e.target_node_id,
                        e.target_column,
                        e.transformation_type,
                        e.expression,
                        u.depth + 1 AS depth,
                        u.path || (lower(e.source_node_id) || '::' || lower(e.source_column))
                    FROM up_lineage u
                    JOIN column_lineage_edges e
                      ON e.project_id = %s
                     AND e.target_node_id = u.source_node_id
                     AND lower(e.target_column) = lower(u.source_column)
                    WHERE e.source_node_id IS NOT NULL
                      AND e.source_column IS NOT NULL
                      AND u.depth < %s
                      AND NOT ((lower(e.source_node_id) || '::' || lower(e.source_column)) = ANY(u.path))
                )
                SELECT
                    source_node_id,
                    source_column,
                    target_node_id,
                    target_column,
                    transformation_type,
                    expression,
                    depth
                FROM up_lineage
                LIMIT %s
                """,
                (
                    project_id,
                    unique_id,
                    column_name,
                    project_id,
                    max_depth,
                    MAX_RECURSIVE_SCAN_ROWS,
                ),
            ).fetchall()

        if direction in {"both", "downstream"}:
            downstream_raw = conn.execute(
                """
                WITH RECURSIVE down_lineage AS (
                    SELECT
                        e.source_node_id,
                        e.source_column,
                        e.target_node_id,
                        e.target_column,
                        e.transformation_type,
                        e.expression,
                        1 AS depth,
                        ARRAY[
                            lower(e.source_node_id) || '::' || lower(e.source_column),
                            lower(e.target_node_id) || '::' || lower(e.target_column)
                        ] AS path
                    FROM column_lineage_edges e
                    WHERE e.project_id = %s
                      AND e.source_node_id = %s
                      AND lower(e.source_column) = lower(%s)
                      AND e.source_node_id IS NOT NULL
                      AND e.source_column IS NOT NULL

                    UNION ALL

                    SELECT
                        e.source_node_id,
                        e.source_column,
                        e.target_node_id,
                        e.target_column,
                        e.transformation_type,
                        e.expression,
                        d.depth + 1 AS depth,
                        d.path || (lower(e.target_node_id) || '::' || lower(e.target_column))
                    FROM down_lineage d
                    JOIN column_lineage_edges e
                      ON e.project_id = %s
                     AND e.source_node_id = d.target_node_id
                     AND lower(e.source_column) = lower(d.target_column)
                    WHERE e.source_node_id IS NOT NULL
                      AND e.source_column IS NOT NULL
                      AND d.depth < %s
                      AND NOT ((lower(e.target_node_id) || '::' || lower(e.target_column)) = ANY(d.path))
                )
                SELECT
                    source_node_id,
                    source_column,
                    target_node_id,
                    target_column,
                    transformation_type,
                    expression,
                    depth
                FROM down_lineage
                LIMIT %s
                """,
                (
                    project_id,
                    unique_id,
                    column_name,
                    project_id,
                    max_depth,
                    MAX_RECURSIVE_SCAN_ROWS,
                ),
            ).fetchall()

        upstream_edges_raw, up_truncated = _dedupe_and_cap_edges(upstream_raw)
        downstream_edges_raw, down_truncated = _dedupe_and_cap_edges(downstream_raw)
        truncated = up_truncated or down_truncated

        # Fetch catalog metadata for all referenced nodes in a single query
        referenced_node_ids = {unique_id}
        for r in upstream_edges_raw:
            if r.get("source_node_id"):
                referenced_node_ids.add(r["source_node_id"])
            referenced_node_ids.add(r["target_node_id"])
        for r in downstream_edges_raw:
            if r.get("source_node_id"):
                referenced_node_ids.add(r["source_node_id"])
            referenced_node_ids.add(r["target_node_id"])

        meta_rows = conn.execute(
            """
            SELECT unique_id, name, resource_type, schema_name, columns
            FROM catalog_nodes
            WHERE project_id = %s AND unique_id = ANY(%s)
            """,
            (project_id, list(referenced_node_ids)),
        ).fetchall()
        node_meta_by_id = {r["unique_id"]: r for r in meta_rows}

        canonical_col, col_meta = _lookup_column_meta(node.get("columns"), column_name)
        if not col_meta and direct_incoming:
            canonical_col = str(direct_incoming[0]["target_column"])

        own_description = str(col_meta.get("description") or "").strip()

        # Resolve inherited description when own description is empty
        inherited_description: str | None = None
        inherited_from_node: str | None = None
        inherited_from_node_name: str | None = None
        inherited_from_column: str | None = None

        if not own_description:
            if direction in {"both", "upstream"}:
                # Resolve directly from already-fetched upstream edges (sorted by shallowest depth)
                for edge in upstream_edges_raw:
                    src_id = edge.get("source_node_id")
                    src_col = edge.get("source_column")
                    if not src_id or not src_col:
                        continue
                    src_meta = node_meta_by_id.get(src_id)
                    if not src_meta:
                        continue
                    matched_col, matched_meta = _lookup_column_meta(
                        src_meta.get("columns"), src_col
                    )
                    desc = str(matched_meta.get("description") or "").strip()
                    if desc:
                        inherited_description = desc
                        inherited_from_node = src_id
                        inherited_from_node_name = src_meta["name"]
                        inherited_from_column = matched_col
                        break
            else:
                inherited_map = _fetch_batched_inherited_descriptions(
                    conn=conn,
                    project_id=project_id,
                    target_node_id=unique_id,
                    undocumented_columns_lower=[canonical_col.lower()],
                    max_depth=max_depth,
                )
                inh = inherited_map.get(canonical_col.lower())
                if inh:
                    inherited_description = inh["inherited_description"]
                    inherited_from_node = inh["inherited_from_node"]
                    inherited_from_node_name = inh["inherited_from_node_name"]
                    inherited_from_column = inh["inherited_from_column"]

    def _enrich_edges(raw_edges: list[dict[str, Any]]) -> list[dict[str, Any]]:
        enriched = []
        for r in raw_edges:
            src_id = r.get("source_node_id")
            tgt_id = r["target_node_id"]
            src_meta = node_meta_by_id.get(src_id) if src_id else None
            tgt_meta = node_meta_by_id.get(tgt_id)
            enriched.append(
                {
                    "source_node_id": src_id,
                    "source_node_name": src_meta["name"] if src_meta else (_short_name(src_id) if src_id else None),
                    "source_column": r.get("source_column"),
                    "target_node_id": tgt_id,
                    "target_node_name": tgt_meta["name"] if tgt_meta else _short_name(tgt_id),
                    "target_column": r["target_column"],
                    "transformation_type": r["transformation_type"],
                    "expression": r.get("expression"),
                    "depth": int(r["depth"]),
                }
            )
        return enriched

    def _build_nodes_list(
        raw_edges: list[dict[str, Any]],
        side: Literal["source", "target"],
    ) -> list[dict[str, Any]]:
        seen: dict[tuple[str, str], dict[str, Any]] = {}
        for r in raw_edges:
            nid = r.get("source_node_id") if side == "source" else r["target_node_id"]
            cname = r.get("source_column") if side == "source" else r["target_column"]
            if not nid or not cname:
                continue
            key = (nid, cname.lower())
            depth = int(r["depth"])
            if key in seen and seen[key]["depth"] <= depth:
                continue
            meta = node_meta_by_id.get(nid)
            matched_col, matched_col_meta = _lookup_column_meta(
                meta.get("columns") if meta else None, cname
            )
            seen[key] = {
                "unique_id": nid,
                "name": meta["name"] if meta else _short_name(nid),
                "resource_type": meta["resource_type"] if meta else nid.split(".")[0],
                "schema_name": meta.get("schema_name") if meta else None,
                "column": matched_col,
                "description": str(matched_col_meta.get("description") or "").strip() or None,
                "depth": depth,
            }
        return sorted(seen.values(), key=lambda x: (x["depth"], x["name"], x["column"].lower()))

    col_transform: str | None = None
    col_expression: str | None = None
    for inc in direct_incoming:
        col_transform = _pick_higher_priority_transform(
            col_transform, str(inc["transformation_type"])
        )
        if inc.get("expression") and not col_expression:
            col_expression = inc["expression"]
    if col_transform is None:
        col_transform = "source" if node.get("resource_type") in {"source", "seed"} else "unknown"

    col_warnings = (
        status_row.get("column_warnings")
        if status_row and isinstance(status_row.get("column_warnings"), dict)
        else {}
    )
    model_status = (
        {
            "status": status_row["status"],
            "dialect": status_row["dialect"],
            "warning_code": status_row["warning_code"],
            "warning_message": status_row["warning_message"],
            "column_warnings": col_warnings,
        }
        if status_row
        else None
    )

    return {
        "node": {
            "unique_id": node["unique_id"],
            "name": node["name"],
            "resource_type": node["resource_type"],
            "database_name": node.get("database_name"),
            "schema_name": node.get("schema_name"),
        },
        "column": {
            "name": canonical_col,
            "type": col_meta.get("type"),
            "description": own_description,
            "inherited_description": inherited_description,
            "inherited_from_node": inherited_from_node,
            "inherited_from_node_name": inherited_from_node_name,
            "inherited_from_column": inherited_from_column,
            "transformation_type": col_transform,
            "expression": col_expression,
            "warning": _lookup_column_warning(col_warnings, canonical_col),
        },
        "model_status": model_status,
        "upstream": {
            "nodes": _build_nodes_list(upstream_edges_raw, "source"),
            "edges": _enrich_edges(upstream_edges_raw),
        },
        "downstream": {
            "nodes": _build_nodes_list(downstream_edges_raw, "target"),
            "edges": _enrich_edges(downstream_edges_raw),
        },
        "max_depth": max_depth,
        "truncated": truncated,
    }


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
