"""Metadata-only 1-hop column-level lineage extractor powered by SQLGlot.

Prioritized for Oracle dbt Core projects while supporting major SQL dialects
(Postgres, Snowflake, BigQuery, DuckDB, T-SQL, Redshift, Databricks/Spark,
Trino, MySQL). Never requires warehouse credentials and never raises uncaught
exceptions that would abort artifact ingestion.
"""

from __future__ import annotations

import logging
import os
import re
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.lineage import lineage as sqlglot_lineage
from sqlglot.schema import MappingSchema

logger = logging.getLogger(__name__)

MAX_SQL_CHARS = max(1_000, int(os.getenv("CLL_MAX_SQL_CHARS", "250000")))
MAX_TOTAL_SECONDS = max(1.0, float(os.getenv("CLL_MAX_TOTAL_SECONDS", "30.0")))
MAX_EXPRESSION_LENGTH = 500
MAX_WARNING_LENGTH = 500

ADAPTER_TO_DIALECT: dict[str, str] = {
    "oracle": "oracle",
    "postgres": "postgres",
    "postgresql": "postgres",
    "alloydb": "postgres",
    "snowflake": "snowflake",
    "bigquery": "bigquery",
    "duckdb": "duckdb",
    "sqlserver": "tsql",
    "tsql": "tsql",
    "fabric": "tsql",
    "synapse": "tsql",
    "redshift": "redshift",
    "databricks": "databricks",
    "spark": "spark",
    "trino": "trino",
    "presto": "trino",
    "mysql": "mysql",
    "mariadb": "mysql",
    "sqlite": "sqlite",
    "clickhouse": "clickhouse",
}

ORACLE_PSEUDOCOLUMNS = frozenset(
    {
        "level",
        "rownum",
        "rowid",
        "connect_by_isleaf",
        "connect_by_iscycle",
        "sysdate",
        "systimestamp",
        "current_date",
        "current_timestamp",
        "user",
        "uid",
    }
)

_RE_PLSQL_BLOCK = re.compile(
    r"^\s*(?:DECLARE\b|BEGIN\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:PROCEDURE|FUNCTION|TRIGGER|PACKAGE)\b)",
    re.IGNORECASE | re.DOTALL,
)
_RE_MERGE_LOG_ERRORS = re.compile(
    r"\bMERGE\b[\s\S]*?\bLOG\s+ERRORS\b",
    re.IGNORECASE,
)
_RE_ORACLE_MODEL_CLAUSE = re.compile(
    r"\bMODEL\b[\s\S]*?\bDIMENSION\s+BY\b",
    re.IGNORECASE,
)
_RE_SQL_COMMENTS = re.compile(
    r"(--[^\n]*|/\*[\s\S]*?\*/)",
)


@dataclass(frozen=True)
class ColumnLineageEdgeRecord:
    source_node_id: str | None
    source_column: str | None
    target_node_id: str
    target_column: str
    transformation_type: str  # passthrough | renamed | derived | source | unknown
    expression: str | None


@dataclass
class ModelLineageStatusRecord:
    unique_id: str
    dialect: str | None
    status: str  # complete | partial | skipped | failed
    warning_code: str | None = None
    warning_message: str | None = None
    column_warnings: dict[str, dict[str, str]] = field(default_factory=dict)


@dataclass
class ProjectColumnLineageResult:
    dialect: str | None
    edges: list[ColumnLineageEdgeRecord] = field(default_factory=list)
    statuses: list[ModelLineageStatusRecord] = field(default_factory=list)


def detect_sqlglot_dialect(manifest: dict[str, Any]) -> str | None:
    """Map dbt manifest metadata.adapter_type to a SQLGlot dialect name."""
    meta = manifest.get("metadata")
    if not isinstance(meta, dict):
        return None
    adapter = meta.get("adapter_type")
    if not isinstance(adapter, str) or not adapter.strip():
        return None
    return ADAPTER_TO_DIALECT.get(adapter.strip().lower())


def _strip_identifier_quotes(ident: str) -> str:
    s = ident.strip()
    if len(s) >= 2 and (
        (s[0] == '"' and s[-1] == '"')
        or (s[0] == "`" and s[-1] == "`")
        or (s[0] == "[" and s[-1] == "]")
    ):
        return s[1:-1].strip()
    return s


def _split_relation_name(relation_name: str | None) -> tuple[str, ...]:
    """Parse dbt's relation_name (e.g. '\"DB\".\"SCHEMA\".\"TBL\"' or 'SCHEMA.TBL') into parts."""
    if not relation_name or not isinstance(relation_name, str):
        return ()
    parts: list[str] = []
    buf: list[str] = []
    in_quote: str | None = None
    for ch in relation_name.strip():
        if in_quote:
            if (in_quote == "[" and ch == "]") or ch == in_quote:
                in_quote = None
            buf.append(ch)
        elif ch in {'"', "`", "["}:
            in_quote = ch
            buf.append(ch)
        elif ch == ".":
            cleaned = _strip_identifier_quotes("".join(buf))
            if cleaned:
                parts.append(cleaned)
            buf = []
        else:
            buf.append(ch)
    if buf:
        cleaned = _strip_identifier_quotes("".join(buf))
        if cleaned:
            parts.append(cleaned)
    return tuple(parts)


def _strip_leading_comments(sql: str) -> str:
    return _RE_SQL_COMMENTS.sub(" ", sql).strip()


def _detect_oracle_vendor_syntax(sql: str, dialect: str | None) -> tuple[str, str] | None:
    """Detect unsupported Oracle vendor constructs so we emit clear warnings."""
    cleaned = _strip_leading_comments(sql)
    if _RE_PLSQL_BLOCK.search(cleaned):
        return (
            "unsupported_oracle_syntax",
            "Unsupported Oracle PL/SQL block; column lineage requires a SELECT query.",
        )
    if _RE_MERGE_LOG_ERRORS.search(cleaned):
        return (
            "unsupported_oracle_syntax",
            "Unsupported Oracle MERGE ... LOG ERRORS syntax; column lineage requires a SELECT query.",
        )
    if _RE_ORACLE_MODEL_CLAUSE.search(cleaned):
        return (
            "unsupported_oracle_syntax",
            "Unsupported Oracle MODEL clause syntax; column lineage cannot be parsed.",
        )
    if dialect == "oracle" and re.match(r"^\s*MERGE\b", cleaned, re.IGNORECASE):
        return (
            "non_select_statement",
            "MERGE statements are not supported for column lineage; only SELECT queries are analyzed.",
        )
    return None


def _truncate(text: str | None, limit: int) -> str | None:
    if text is None:
        return None
    compact = " ".join(text.split())
    if not compact:
        return None
    if len(compact) <= limit:
        return compact
    return compact[: limit - 3].rstrip() + "..."


def _clean_expression_preview(expression: exp.Expression | None, dialect: str | None) -> str | None:
    if expression is None:
        return None
    inner = expression.this if isinstance(expression, exp.Alias) else expression
    if inner is None:
        return None
    try:
        rendered = inner.sql(dialect=dialect) if dialect else inner.sql()
    except Exception:
        rendered = str(inner)
    return _truncate(rendered, MAX_EXPRESSION_LENGTH)


def _is_plain_column_expr(expression: exp.Expression | None) -> bool:
    """Return True if an expression is strictly a direct column reference (optionally aliased)."""
    if expression is None:
        return False
    inner = expression.this if isinstance(expression, exp.Alias) else expression
    while isinstance(inner, exp.Paren):
        inner = inner.this
    return isinstance(inner, exp.Column)


def _extract_column_name_from_leaf(leaf_name: str) -> str:
    """Extract the bare column name from a SQLGlot lineage leaf node name like 'ORDERS.ID'."""
    name = (leaf_name or "").strip()
    if not name or name == "*":
        return "*"
    # Take the last dot-separated segment outside quotes
    parts = _split_relation_name(name)
    if parts:
        return parts[-1]
    return _strip_identifier_quotes(name.split(".")[-1])


def _is_oracle_dual(table: exp.Table, dialect: str | None) -> bool:
    if dialect != "oracle":
        return False
    t_name = (table.name or "").strip().lower()
    db_name = (table.db or "").strip().lower()
    cat_name = (table.catalog or "").strip().lower()
    return t_name == "dual" and not cat_name and db_name in {"", "sys"}


def _build_node_columns_registry(
    manifest: dict[str, Any],
    catalog: dict[str, Any] | None,
) -> dict[str, dict[str, str]]:
    """Build {unique_id: {canonical_col_name: sql_type}} preferring catalog.json over manifest.json."""
    catalog_nodes: dict[str, Any] = {}
    if isinstance(catalog, dict):
        if isinstance(catalog.get("nodes"), dict):
            catalog_nodes.update(catalog["nodes"])
        if isinstance(catalog.get("sources"), dict):
            catalog_nodes.update(catalog["sources"])

    raw_combined: dict[str, Any] = {}
    if isinstance(manifest.get("nodes"), dict):
        raw_combined.update(manifest["nodes"])
    if isinstance(manifest.get("sources"), dict):
        raw_combined.update(manifest["sources"])

    registry: dict[str, dict[str, str]] = {}
    for uid, node in raw_combined.items():
        if not isinstance(uid, str) or not isinstance(node, dict):
            continue
        if node.get("resource_type") not in {"model", "source", "seed", "snapshot"}:
            continue

        cols: dict[str, str] = {}
        lower_to_canonical: dict[str, str] = {}

        # 1. Manifest columns first for canonical casing
        manifest_cols = node.get("columns")
        if isinstance(manifest_cols, dict):
            for col_name, col_meta in manifest_cols.items():
                if not isinstance(col_name, str) or not col_name.strip():
                    continue
                dtype = "VARCHAR"
                if isinstance(col_meta, dict) and isinstance(col_meta.get("data_type"), str):
                    dtype = col_meta["data_type"] or "VARCHAR"
                cols[col_name] = dtype
                lower_to_canonical[col_name.lower()] = col_name

        # 2. Catalog columns override/add warehouse types & unannotated columns
        cat_node = catalog_nodes.get(uid)
        cat_cols = cat_node.get("columns") if isinstance(cat_node, dict) else None
        if isinstance(cat_cols, dict):
            for col_name, col_meta in cat_cols.items():
                if not isinstance(col_name, str) or not col_name.strip():
                    continue
                dtype = "VARCHAR"
                if isinstance(col_meta, dict) and isinstance(col_meta.get("type"), str):
                    dtype = col_meta["type"] or "VARCHAR"
                canonical = lower_to_canonical.get(col_name.lower(), col_name)
                cols[canonical] = dtype
                lower_to_canonical[col_name.lower()] = canonical

        registry[uid] = cols

    return registry


@dataclass
class _RelationInfo:
    unique_id: str
    database: str | None
    schema: str | None
    table: str
    relation_parts: tuple[str, ...]


def _extract_relation_info(uid: str, node: dict[str, Any]) -> _RelationInfo:
    db = str(node["database"]).strip() if node.get("database") else None
    schema = str(node["schema"]).strip() if node.get("schema") else None
    # dbt sources use `identifier` (falling back to `name`); models use `alias` (falling back to `name`)
    table = str(
        node.get("identifier") or node.get("alias") or node.get("name") or ""
    ).strip()
    rel_parts = _split_relation_name(node.get("relation_name"))
    if not table and rel_parts:
        table = rel_parts[-1]
    return _RelationInfo(
        unique_id=uid,
        database=db,
        schema=schema,
        table=table,
        relation_parts=rel_parts,
    )


def _register_schema_entry(
    schema_dict: dict[str, Any],
    parts: tuple[str, ...],
    columns: dict[str, str],
) -> None:
    """Insert a table's columns into a nested sqlglot schema dictionary."""
    if not columns or not parts:
        return
    clean_parts = [p for p in parts if p]
    if not clean_parts:
        return

    if len(clean_parts) == 1:
        tbl = clean_parts[0]
        if tbl not in schema_dict or not isinstance(schema_dict[tbl], dict):
            schema_dict[tbl] = dict(columns)
    elif len(clean_parts) == 2:
        db, tbl = clean_parts
        db_bucket = schema_dict.setdefault(db, {})
        if isinstance(db_bucket, dict) and tbl not in db_bucket:
            db_bucket[tbl] = dict(columns)
    else:
        cat, db, tbl = clean_parts[-3], clean_parts[-2], clean_parts[-1]
        cat_bucket = schema_dict.setdefault(cat, {})
        if isinstance(cat_bucket, dict):
            db_bucket = cat_bucket.setdefault(db, {})
            if isinstance(db_bucket, dict) and tbl not in db_bucket:
                db_bucket[tbl] = dict(columns)


def _determine_query_table_depth(parsed_expr: exp.Query, dialect: str | None) -> int:
    """Inspect table references in a parsed query to determine uniform schema nesting depth (1, 2, or 3)."""
    cte_names = {
        cte.alias_or_name.lower()
        for cte in parsed_expr.find_all(exp.CTE)
        if cte.alias_or_name
    }
    max_depth = 1
    for tbl in parsed_expr.find_all(exp.Table):
        if _is_oracle_dual(tbl, dialect):
            continue
        if not tbl.db and not tbl.catalog and (tbl.name or "").lower() in cte_names:
            continue
        if tbl.catalog:
            max_depth = 3
            break
        if tbl.db:
            max_depth = max(max_depth, 2)
    return max_depth


def _build_model_schema_and_lookup(
    model_uid: str,
    model_info: _RelationInfo,
    parent_uids: list[str],
    all_relations: dict[str, _RelationInfo],
    columns_registry: dict[str, dict[str, str]],
    parsed_expr: exp.Query,
    dialect: str | None,
) -> tuple[MappingSchema | None, dict[tuple[str, ...], str], dict[str, str]]:
    """Construct a uniform-depth MappingSchema, relation->unique_id lookup, and qualify kwargs.

    Prioritizes the model's declared dbt `parents` (`ref()` / `source()`) so
    Oracle 2-part `SCHEMA.TABLE` and default-schema unqualified table names
    resolve unambiguously without cross-project collisions.
    """
    schema_dict: dict[str, Any] = {}
    lookup: dict[tuple[str, ...], str] = {}
    ambiguous_short: set[tuple[str, ...]] = set()

    depth = _determine_query_table_depth(parsed_expr, dialect)
    default_catalog = model_info.database or "__default_catalog__"
    default_schema = model_info.schema or "__default_schema__"

    def _register_at_depth(rel: _RelationInfo, cols: dict[str, str]) -> None:
        if not cols:
            return
        tbl_name = rel.relation_parts[-1] if rel.relation_parts else rel.table
        if not tbl_name:
            return
        rel_schema = (
            rel.relation_parts[-2]
            if len(rel.relation_parts) >= 2
            else (rel.schema or default_schema)
        )
        rel_cat = (
            rel.relation_parts[-3]
            if len(rel.relation_parts) >= 3
            else (rel.database or default_catalog)
        )

        if depth == 1:
            _register_schema_entry(schema_dict, (tbl_name,), cols)
        elif depth == 2:
            _register_schema_entry(schema_dict, (rel_schema, tbl_name), cols)
            # Also register under default_schema so unqualified Oracle references resolve
            if rel_schema.lower() != default_schema.lower():
                _register_schema_entry(schema_dict, (default_schema, tbl_name), cols)
        else:
            _register_schema_entry(schema_dict, (rel_cat, rel_schema, tbl_name), cols)
            if rel_cat.lower() != default_catalog.lower():
                _register_schema_entry(schema_dict, (default_catalog, rel_schema, tbl_name), cols)
            if (
                rel_cat.lower() != default_catalog.lower()
                or rel_schema.lower() != default_schema.lower()
            ):
                _register_schema_entry(
                    schema_dict, (default_catalog, default_schema, tbl_name), cols
                )

    def _add_candidate(rel: _RelationInfo, is_parent: bool) -> None:
        cols = columns_registry.get(rel.unique_id, {})
        candidate_keys: list[tuple[str, ...]] = []

        if rel.relation_parts:
            candidate_keys.append(rel.relation_parts)
            if len(rel.relation_parts) == 3:
                candidate_keys.append(rel.relation_parts[1:])
            candidate_keys.append((rel.relation_parts[-1],))

        if rel.database and rel.schema and rel.table:
            candidate_keys.append((rel.database, rel.schema, rel.table))
        if rel.schema and rel.table:
            candidate_keys.append((rel.schema, rel.table))
        if rel.table:
            candidate_keys.append((rel.table,))

        for parts in candidate_keys:
            norm = tuple(p.lower() for p in parts if p)
            if not norm:
                continue
            if is_parent:
                if norm not in lookup:
                    lookup[norm] = rel.unique_id
                elif lookup[norm] != rel.unique_id and len(norm) == 1:
                    cur_schema = (model_info.schema or "").lower()
                    if cur_schema and (rel.schema or "").lower() == cur_schema:
                        lookup[norm] = rel.unique_id
            else:
                if len(norm) >= 2:
                    if norm not in lookup and norm not in ambiguous_short:
                        lookup[norm] = rel.unique_id
                    elif norm in lookup and lookup[norm] != rel.unique_id:
                        ambiguous_short.add(norm)

        if is_parent and cols:
            _register_at_depth(rel, cols)

    for pid in parent_uids:
        rel = all_relations.get(pid)
        if rel:
            _add_candidate(rel, is_parent=True)

    parent_set = set(parent_uids)
    for uid, rel in all_relations.items():
        if uid == model_uid or uid in parent_set:
            continue
        _add_candidate(rel, is_parent=False)

    qualify_kwargs: dict[str, str] = {}
    if depth >= 2 and schema_dict:
        qualify_kwargs["db"] = default_schema
    if depth >= 3 and schema_dict:
        qualify_kwargs["catalog"] = default_catalog

    mapping_schema = MappingSchema(schema_dict, dialect=dialect) if schema_dict else None
    return mapping_schema, lookup, qualify_kwargs


def _resolve_table_to_unique_id(
    table: exp.Table,
    lookup: dict[tuple[str, ...], str],
    default_schema: str | None,
) -> str | None:
    cat = _strip_identifier_quotes(table.catalog).lower() if table.catalog else ""
    db = _strip_identifier_quotes(table.db).lower() if table.db else ""
    tbl = _strip_identifier_quotes(table.name).lower() if table.name else ""
    if not tbl:
        return None

    candidates: list[tuple[str, ...]] = []
    if cat and db:
        candidates.append((cat, db, tbl))
    if db:
        candidates.append((db, tbl))
    if not db and default_schema:
        candidates.append((default_schema.lower(), tbl))
    candidates.append((tbl,))

    for key in candidates:
        matched = lookup.get(key)
        if matched:
            return matched
    return None


def _format_table_ref(table: exp.Table) -> str:
    parts = [p for p in (table.catalog, table.db, table.name) if p]
    return ".".join(parts) or str(table)


def _topological_model_order(
    model_uids: list[str],
    parent_map: dict[str, Any],
) -> list[str]:
    """Order models upstream-first so inferred output columns propagate across SELECT * chains."""
    model_set = set(model_uids)
    in_degree: dict[str, int] = {uid: 0 for uid in model_uids}
    dependents: dict[str, list[str]] = {uid: [] for uid in model_uids}

    for uid in model_uids:
        raw_parents = parent_map.get(uid)
        if not isinstance(raw_parents, list):
            continue
        seen_parents: set[str] = set()
        for p in raw_parents:
            if isinstance(p, str) and p in model_set and p != uid and p not in seen_parents:
                seen_parents.add(p)
                in_degree[uid] += 1
                dependents[p].append(uid)

    queue: deque[str] = deque(sorted(uid for uid, deg in in_degree.items() if deg == 0))
    ordered: list[str] = []
    while queue:
        cur = queue.popleft()
        ordered.append(cur)
        for nxt in sorted(dependents[cur]):
            in_degree[nxt] -= 1
            if in_degree[nxt] == 0:
                queue.append(nxt)

    # Append any cyclic leftovers deterministically
    if len(ordered) < len(model_uids):
        ordered_set = set(ordered)
        ordered.extend(sorted(uid for uid in model_uids if uid not in ordered_set))

    return ordered


def _canonical_column_name(
    raw_name: str,
    known_columns: dict[str, str],
) -> str:
    cleaned = _strip_identifier_quotes(raw_name)
    if not cleaned:
        return raw_name
    lower_target = cleaned.lower()
    for canonical in known_columns:
        if canonical.lower() == lower_target:
            return canonical
    return cleaned


def _extract_model_column_lineage(
    model_uid: str,
    raw_node: dict[str, Any],
    model_info: _RelationInfo,
    parent_uids: list[str],
    all_relations: dict[str, _RelationInfo],
    columns_registry: dict[str, dict[str, str]],
    dialect: str | None,
    max_sql_chars: int = MAX_SQL_CHARS,
) -> tuple[list[ColumnLineageEdgeRecord], ModelLineageStatusRecord, list[str]]:
    """Extract 1-hop column lineage edges and status for a single dbt model."""
    # 1. Python model check
    language = str(raw_node.get("language") or "sql").strip().lower()
    orig_path = str(raw_node.get("original_file_path") or "").strip().lower()
    if language == "python" or orig_path.endswith(".py"):
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="skipped",
                warning_code="python_model",
                warning_message="Column lineage is skipped for dbt Python models.",
            ),
            [],
        )

    # 2. Compiled SQL check (do NOT silently parse uncompiled raw_code Jinja)
    compiled_code = raw_node.get("compiled_code") or raw_node.get("compiled_sql")
    if not isinstance(compiled_code, str) or not compiled_code.strip():
        raw_code = raw_node.get("raw_code") or raw_node.get("raw_sql")
        if isinstance(raw_code, str) and raw_code.strip():
            return (
                [],
                ModelLineageStatusRecord(
                    unique_id=model_uid,
                    dialect=dialect,
                    status="skipped",
                    warning_code="missing_compiled_code",
                    warning_message=(
                        "No compiled_code found in manifest.json (only dbt parse ran). "
                        "Run dbt compile, dbt run, or dbt build before uploading artifacts."
                    ),
                ),
                [],
            )
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="skipped",
                warning_code="empty_sql",
                warning_message="Model contains no compiled SQL to analyze.",
            ),
            [],
        )

    sql_text = compiled_code.strip()

    # 3. Cross-platform size guard
    if len(sql_text) > max_sql_chars:
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="skipped",
                warning_code="sql_too_large",
                warning_message=(
                    f"Compiled SQL exceeds the {max_sql_chars:,} character safety limit "
                    "for column lineage extraction."
                ),
            ),
            [],
        )

    # 4. Pre-check known unsupported Oracle vendor constructs
    oracle_issue = _detect_oracle_vendor_syntax(sql_text, dialect)
    if oracle_issue is not None:
        code, msg = oracle_issue
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="skipped",
                warning_code=code,
                warning_message=msg,
            ),
            [],
        )

    # 5. Parse AST with SQLGlot
    try:
        parsed_expr = sqlglot.parse_one(sql_text, read=dialect)
    except SqlglotError as exc:
        err_msg = _truncate(str(exc), MAX_WARNING_LENGTH) or "Syntax error"
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="failed",
                warning_code="parse_error",
                warning_message=f"SQLGlot could not parse {dialect or 'SQL'} query: {err_msg}",
            ),
            [],
        )
    except Exception as exc:
        err_msg = _truncate(str(exc), MAX_WARNING_LENGTH) or type(exc).__name__
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="failed",
                warning_code="parse_error",
                warning_message=f"Unexpected parser failure: {err_msg}",
            ),
            [],
        )

    if not isinstance(parsed_expr, exp.Query):
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="skipped",
                warning_code="non_select_statement",
                warning_message=(
                    f"Unsupported {type(parsed_expr).__name__} statement; "
                    "column lineage only analyzes SELECT queries."
                ),
            ),
            [],
        )

    # 6. Build focused schema + relation lookup for this model
    model_schema, relation_lookup, qualify_kwargs = _build_model_schema_and_lookup(
        model_uid=model_uid,
        model_info=model_info,
        parent_uids=parent_uids,
        all_relations=all_relations,
        columns_registry=columns_registry,
        parsed_expr=parsed_expr,
        dialect=dialect,
    )

    # 7. Run single-pass SQLGlot lineage(column=None, ...) so cross-column qualification is cached
    try:
        lineage_map = sqlglot_lineage(
            column=None,
            sql=parsed_expr,
            schema=model_schema,
            dialect=dialect,
            **qualify_kwargs,
        )
    except SqlglotError as exc:
        err_msg = _truncate(str(exc), MAX_WARNING_LENGTH) or "Lineage analysis error"
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="failed",
                warning_code="parse_error",
                warning_message=f"SQLGlot lineage extraction failed: {err_msg}",
            ),
            [],
        )
    except Exception as exc:
        err_msg = _truncate(str(exc), MAX_WARNING_LENGTH) or type(exc).__name__
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="failed",
                warning_code="parse_error",
                warning_message=f"Unexpected lineage error: {err_msg}",
            ),
            [],
        )

    if not isinstance(lineage_map, dict):
        return (
            [],
            ModelLineageStatusRecord(
                unique_id=model_uid,
                dialect=dialect,
                status="failed",
                warning_code="parse_error",
                warning_message="SQLGlot returned an unexpected lineage structure.",
            ),
            [],
        )

    target_known_cols = columns_registry.get(model_uid, {})
    edges: list[ColumnLineageEdgeRecord] = []
    seen_edge_keys: set[tuple[str | None, str | None, str, str]] = set()
    column_warnings: dict[str, dict[str, str]] = {}
    model_warning_codes: list[str] = []
    model_warning_messages: list[str] = []
    inferred_output_cols: list[str] = []

    def _add_model_warning(code: str, message: str) -> None:
        if code not in model_warning_codes:
            model_warning_codes.append(code)
        if message not in model_warning_messages:
            model_warning_messages.append(message)

    def _add_edge(edge: ColumnLineageEdgeRecord) -> None:
        dedup_key = (
            edge.source_node_id,
            edge.source_column.lower() if edge.source_column is not None else None,
            edge.target_node_id,
            edge.target_column.lower(),
        )
        if dedup_key not in seen_edge_keys:
            seen_edge_keys.add(dedup_key)
            edges.append(edge)

    for raw_out_col, root_node in lineage_map.items():
        if not isinstance(raw_out_col, str):
            continue

        # Detect unresolved SELECT * (e.g. '*' or 'tbl.*')
        stripped_out = raw_out_col.strip()
        if stripped_out == "*" or stripped_out.endswith(".*"):
            warn_msg = (
                "Unresolved SELECT * expansion: upstream table columns are missing "
                "from catalog.json and manifest.json."
            )
            _add_model_warning("unresolved_select_star", warn_msg)
            column_warnings["*"] = {
                "code": "unresolved_select_star",
                "message": warn_msg,
            }
            continue

        target_col = _canonical_column_name(stripped_out, target_known_cols)
        inferred_output_cols.append(target_col)

        # Walk the entire lineage chain (captures transformations inside CTEs/subqueries too)
        steps = list(root_node.walk())
        non_leaf_steps = [s for s in steps if not isinstance(s.source, exp.Table)]
        leaf_steps = [s for s in steps if isinstance(s.source, exp.Table)]

        has_transformation_expr = False
        best_formula_expr: exp.Expression | None = None
        for step in non_leaf_steps:
            step_expr = getattr(step, "expression", None)
            if step_expr is not None and not _is_plain_column_expr(step_expr):
                has_transformation_expr = True
                if best_formula_expr is None:
                    best_formula_expr = step_expr

        if best_formula_expr is None:
            best_formula_expr = getattr(root_node, "expression", None)

        resolved_sources: list[tuple[str, str]] = []
        seen_resolved: set[tuple[str, str]] = set()
        unmapped_tables: list[str] = []
        unresolved_star_leaf = False

        for leaf in leaf_steps:
            table_expr = leaf.source
            if not isinstance(table_expr, exp.Table):
                continue

            # Adjustment #4: Never flag Oracle DUAL as an unmapped table reference
            if _is_oracle_dual(table_expr, dialect):
                continue

            raw_leaf_col = _extract_column_name_from_leaf(leaf.name)
            if raw_leaf_col == "*":
                unresolved_star_leaf = True
                continue

            src_uid = _resolve_table_to_unique_id(
                table=table_expr,
                lookup=relation_lookup,
                default_schema=model_info.schema,
            )
            if src_uid is None:
                tbl_label = _format_table_ref(table_expr)
                if tbl_label not in unmapped_tables:
                    unmapped_tables.append(tbl_label)
                continue

            src_known_cols = columns_registry.get(src_uid, {})
            # In Oracle CONNECT BY queries, SQLGlot qualifies pseudocolumns like LEVEL onto the table;
            # treat known Oracle pseudocolumns absent from the table's schema as constant/source values.
            if (
                dialect == "oracle"
                and raw_leaf_col.lower() in ORACLE_PSEUDOCOLUMNS
                and src_known_cols
                and not any(k.lower() == raw_leaf_col.lower() for k in src_known_cols)
            ):
                continue

            src_col = _canonical_column_name(raw_leaf_col, src_known_cols)
            pair_key = (src_uid, src_col.lower())
            if pair_key not in seen_resolved:
                seen_resolved.add(pair_key)
                resolved_sources.append((src_uid, src_col))

        if unresolved_star_leaf:
            warn_msg = (
                f"Column '{target_col}' depends on an unresolved SELECT * whose upstream "
                "columns are missing from catalog.json and manifest.json."
            )
            _add_model_warning("unresolved_select_star", warn_msg)
            column_warnings[target_col] = {
                "code": "unresolved_select_star",
                "message": warn_msg,
            }

        if unmapped_tables:
            tbl_list = ", ".join(unmapped_tables[:3])
            warn_msg = (
                f"Referenced table(s) ({tbl_list}) do not match any manifest dependency."
            )
            _add_model_warning("unmapped_table_reference", warn_msg)
            column_warnings[target_col] = {
                "code": "unmapped_table_reference",
                "message": warn_msg,
            }

        expr_preview = _clean_expression_preview(best_formula_expr, dialect)

        if not resolved_sources:
            if unresolved_star_leaf or unmapped_tables:
                _add_edge(
                    ColumnLineageEdgeRecord(
                        source_node_id=None,
                        source_column=None,
                        target_node_id=model_uid,
                        target_column=target_col,
                        transformation_type="unknown",
                        expression=expr_preview,
                    )
                )
            else:
                # Constant/literal/zero-arg expression (e.g. SYSDATE, 'USD', CURRENT_TIMESTAMP, LEVEL)
                _add_edge(
                    ColumnLineageEdgeRecord(
                        source_node_id=None,
                        source_column=None,
                        target_node_id=model_uid,
                        target_column=target_col,
                        transformation_type="source",
                        expression=expr_preview,
                    )
                )
            continue

        if (
            len(resolved_sources) == 1
            and not has_transformation_expr
            and not unmapped_tables
            and not unresolved_star_leaf
        ):
            src_uid, src_col = resolved_sources[0]
            t_type = "passthrough" if src_col.lower() == target_col.lower() else "renamed"
            _add_edge(
                ColumnLineageEdgeRecord(
                    source_node_id=src_uid,
                    source_column=src_col,
                    target_node_id=model_uid,
                    target_column=target_col,
                    transformation_type=t_type,
                    expression=None,
                )
            )
        else:
            for src_uid, src_col in resolved_sources:
                _add_edge(
                    ColumnLineageEdgeRecord(
                        source_node_id=src_uid,
                        source_column=src_col,
                        target_node_id=model_uid,
                        target_column=target_col,
                        transformation_type="derived",
                        expression=expr_preview,
                    )
                )

    if model_warning_codes:
        status = "partial"
        primary_code = model_warning_codes[0]
        primary_msg = _truncate(" ".join(model_warning_messages), MAX_WARNING_LENGTH)
    else:
        status = "complete"
        primary_code = None
        primary_msg = None

    return (
        edges,
        ModelLineageStatusRecord(
            unique_id=model_uid,
            dialect=dialect,
            status=status,
            warning_code=primary_code,
            warning_message=primary_msg,
            column_warnings=column_warnings,
        ),
        inferred_output_cols,
    )


def extract_project_column_lineage(
    manifest: dict[str, Any],
    catalog: dict[str, Any] | None = None,
    *,
    max_sql_chars: int = MAX_SQL_CHARS,
    max_total_seconds: float = MAX_TOTAL_SECONDS,
) -> ProjectColumnLineageResult:
    """Extract 1-hop column-level lineage for all SQL models in a dbt manifest.

    Uses a cross-platform wall-clock budget check between models and per-model
    SQL size limits instead of Unix-only signal alarms.
    """
    dialect = detect_sqlglot_dialect(manifest)
    result = ProjectColumnLineageResult(dialect=dialect)

    raw_nodes = manifest.get("nodes")
    raw_sources = manifest.get("sources")
    parent_map = manifest.get("parent_map")
    if not isinstance(raw_nodes, dict):
        raw_nodes = {}
    if not isinstance(raw_sources, dict):
        raw_sources = {}
    if not isinstance(parent_map, dict):
        parent_map = {}

    columns_registry = _build_node_columns_registry(manifest, catalog)

    all_relations: dict[str, _RelationInfo] = {}
    model_uids: list[str] = []

    for uid, node in raw_sources.items():
        if isinstance(uid, str) and isinstance(node, dict):
            all_relations[uid] = _extract_relation_info(uid, node)

    for uid, node in raw_nodes.items():
        if not isinstance(uid, str) or not isinstance(node, dict):
            continue
        rtype = node.get("resource_type")
        if rtype in {"model", "seed", "snapshot"}:
            all_relations[uid] = _extract_relation_info(uid, node)
        if rtype in {"model", "snapshot"}:
            model_uids.append(uid)

    ordered_models = _topological_model_order(model_uids, parent_map)
    started_at = time.monotonic()

    for uid in ordered_models:
        raw_node = raw_nodes[uid]

        # Adjustment #1: Cross-platform wall-clock budget check between models
        elapsed = time.monotonic() - started_at
        if elapsed >= max_total_seconds:
            result.statuses.append(
                ModelLineageStatusRecord(
                    unique_id=uid,
                    dialect=dialect,
                    status="skipped",
                    warning_code="parse_timeout",
                    warning_message=(
                        f"Column lineage extraction exceeded the {max_total_seconds:.0f}s "
                        "ingest time budget; remaining models were skipped."
                    ),
                )
            )
            continue

        raw_parents = parent_map.get(uid)
        parent_uids = (
            [p for p in raw_parents if isinstance(p, str)]
            if isinstance(raw_parents, list)
            else []
        )

        try:
            model_edges, model_status, inferred_cols = _extract_model_column_lineage(
                model_uid=uid,
                raw_node=raw_node,
                model_info=all_relations[uid],
                parent_uids=parent_uids,
                all_relations=all_relations,
                columns_registry=columns_registry,
                dialect=dialect,
                max_sql_chars=max_sql_chars,
            )
        except Exception as exc:
            logger.warning("Column lineage extraction failed for %s: %s", uid, exc)
            result.statuses.append(
                ModelLineageStatusRecord(
                    unique_id=uid,
                    dialect=dialect,
                    status="failed",
                    warning_code="parse_error",
                    warning_message=_truncate(
                        f"Unexpected error during column lineage extraction: {exc}",
                        MAX_WARNING_LENGTH,
                    ),
                )
            )
            continue

        result.edges.extend(model_edges)
        result.statuses.append(model_status)

        # Propagate inferred output columns to downstream models if catalog/manifest omitted them
        if inferred_cols:
            existing_cols = columns_registry.setdefault(uid, {})
            existing_lower = {k.lower() for k in existing_cols}
            for col in inferred_cols:
                if col.lower() not in existing_lower:
                    existing_cols[col] = "VARCHAR"
                    existing_lower.add(col.lower())

    return result
