import asyncio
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

from app.column_lineage import (
    detect_sqlglot_dialect,
    extract_project_column_lineage,
)
from app.main import _parse_and_store_artifacts, app
from app.routers.read import _dedupe_and_cap_edges


async def _call_asgi(
    method: str,
    path: str,
    headers: dict[str, str] | None = None,
    body: bytes = b"",
):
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


class ColumnLineageExtractorTests(unittest.TestCase):
    def test_dialect_detection_maps_major_adapters(self):
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "oracle"}}), "oracle")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "Oracle"}}), "oracle")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "postgres"}}), "postgres")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "snowflake"}}), "snowflake")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "bigquery"}}), "bigquery")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "sqlserver"}}), "tsql")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "databricks"}}), "databricks")
        self.assertEqual(detect_sqlglot_dialect({"metadata": {"adapter_type": "unknown_db"}}), None)
        self.assertEqual(detect_sqlglot_dialect({}), None)

    def test_oracle_legacy_outer_join_nvl_decode_case_and_identifiers(self):
        manifest = {
            "metadata": {"adapter_type": "oracle"},
            "sources": {
                "source.ora.erp.orders": {
                    "resource_type": "source",
                    "name": "orders",
                    "identifier": "ORDERS",
                    "schema": "ERP_RAW",
                    "columns": {
                        "ID": {"name": "ID"},
                        "CUSTOMER_ID": {"name": "CUSTOMER_ID"},
                        "AMOUNT_CENTS": {"name": "AMOUNT_CENTS"},
                        "STATUS": {"name": "STATUS"},
                    },
                },
                "source.ora.erp.customers": {
                    "resource_type": "source",
                    "name": "customers",
                    "identifier": "CUSTOMERS",
                    "schema": "ERP_RAW",
                    "columns": {
                        "ID": {"name": "ID"},
                        "TIER": {"name": "TIER"},
                    },
                },
            },
            "nodes": {
                "model.ora.stg_orders": {
                    "resource_type": "model",
                    "name": "stg_orders",
                    "schema": "ANALYTICS",
                    "compiled_code": """
                        SELECT
                            o.ID AS order_id,
                            o.CUSTOMER_ID,
                            NVL(o.AMOUNT_CENTS, 0) / 100 AS amount_usd,
                            DECODE(o.STATUS, 'C', 'Completed', 'Pending') AS status_label,
                            CASE WHEN o.AMOUNT_CENTS >= 10000 THEN 'HIGH' ELSE 'STD' END AS order_band,
                            c.TIER AS customer_tier,
                            SYSDATE AS loaded_at
                        FROM ERP_RAW.ORDERS o, ERP_RAW.CUSTOMERS c
                        WHERE o.CUSTOMER_ID = c.ID(+)
                    """,
                    "columns": {
                        "order_id": {"name": "order_id"},
                        "customer_id": {"name": "customer_id"},
                        "amount_usd": {"name": "amount_usd"},
                        "status_label": {"name": "status_label"},
                        "order_band": {"name": "order_band"},
                        "customer_tier": {"name": "customer_tier"},
                        "loaded_at": {"name": "loaded_at"},
                    },
                }
            },
            "parent_map": {
                "model.ora.stg_orders": [
                    "source.ora.erp.orders",
                    "source.ora.erp.customers",
                ]
            },
        }

        res = extract_project_column_lineage(manifest)
        self.assertEqual(res.dialect, "oracle")
        self.assertEqual(len(res.statuses), 1)
        self.assertEqual(res.statuses[0].status, "complete")
        self.assertIsNone(res.statuses[0].warning_code)

        by_target = {e.target_column: e for e in res.edges}
        self.assertEqual(by_target["order_id"].transformation_type, "renamed")
        self.assertEqual(by_target["order_id"].source_node_id, "source.ora.erp.orders")
        self.assertEqual(by_target["order_id"].source_column, "ID")

        self.assertEqual(by_target["customer_id"].transformation_type, "passthrough")
        self.assertEqual(by_target["customer_id"].source_column, "CUSTOMER_ID")

        self.assertEqual(by_target["amount_usd"].transformation_type, "derived")
        self.assertIn("NVL", by_target["amount_usd"].expression or "")

        self.assertEqual(by_target["status_label"].transformation_type, "derived")
        self.assertIn("DECODE", by_target["status_label"].expression or "")

        self.assertEqual(by_target["order_band"].transformation_type, "derived")
        self.assertIn("CASE", by_target["order_band"].expression or "")

        self.assertEqual(by_target["customer_tier"].transformation_type, "renamed")
        self.assertEqual(by_target["customer_tier"].source_node_id, "source.ora.erp.customers")
        self.assertEqual(by_target["customer_tier"].source_column, "TIER")

        self.assertEqual(by_target["loaded_at"].transformation_type, "source")
        self.assertIsNone(by_target["loaded_at"].source_node_id)
        self.assertIsNone(by_target["loaded_at"].source_column)
        self.assertEqual(by_target["loaded_at"].expression, "SYSDATE")

    def test_oracle_dual_is_not_flagged_as_unmapped_and_connect_by_works(self):
        manifest = {
            "metadata": {"adapter_type": "oracle"},
            "sources": {
                "source.ora.hr.employees": {
                    "resource_type": "source",
                    "name": "employees",
                    "identifier": "EMPLOYEES",
                    "schema": "HR",
                    "columns": {
                        "EMP_ID": {"name": "EMP_ID"},
                        "MANAGER_ID": {"name": "MANAGER_ID"},
                    },
                }
            },
            "nodes": {
                "model.ora.dual_constants": {
                    "resource_type": "model",
                    "name": "dual_constants",
                    "schema": "ANALYTICS",
                    "compiled_code": "SELECT 'USD' AS ccy, SYSDATE AS run_ts FROM DUAL",
                    "columns": {"ccy": {}, "run_ts": {}},
                },
                "model.ora.emp_hierarchy": {
                    "resource_type": "model",
                    "name": "emp_hierarchy",
                    "schema": "ANALYTICS",
                    "compiled_code": """
                        SELECT EMP_ID, MANAGER_ID, LEVEL AS org_level
                        FROM HR.EMPLOYEES
                        START WITH MANAGER_ID IS NULL
                        CONNECT BY PRIOR EMP_ID = MANAGER_ID
                    """,
                    "columns": {"emp_id": {}, "manager_id": {}, "org_level": {}},
                },
            },
            "parent_map": {
                "model.ora.dual_constants": [],
                "model.ora.emp_hierarchy": ["source.ora.hr.employees"],
            },
        }

        res = extract_project_column_lineage(manifest)
        status_by_id = {s.unique_id: s for s in res.statuses}
        self.assertEqual(status_by_id["model.ora.dual_constants"].status, "complete")
        self.assertIsNone(status_by_id["model.ora.dual_constants"].warning_code)
        self.assertEqual(status_by_id["model.ora.emp_hierarchy"].status, "complete")

        emp_edges = {
            e.target_column: e
            for e in res.edges
            if e.target_node_id == "model.ora.emp_hierarchy"
        }
        self.assertEqual(emp_edges["emp_id"].transformation_type, "passthrough")
        self.assertEqual(emp_edges["emp_id"].source_node_id, "source.ora.hr.employees")
        self.assertEqual(emp_edges["manager_id"].transformation_type, "passthrough")
        # Oracle LEVEL pseudocolumn is treated as a source/constant rather than an upstream table column
        self.assertEqual(emp_edges["org_level"].transformation_type, "source")
        self.assertIsNone(emp_edges["org_level"].source_node_id)

    def test_oracle_default_schema_unqualified_and_cte_derived_expression(self):
        manifest = {
            "metadata": {"adapter_type": "oracle"},
            "sources": {
                "source.ora.analytics.raw_txns": {
                    "resource_type": "source",
                    "name": "raw_txns",
                    "identifier": "RAW_TXNS",
                    "schema": "ANALYTICS",
                    "columns": {"TXN_ID": {}, "GROSS_AMT": {}, "TAX_AMT": {}},
                }
            },
            "nodes": {
                "model.ora.net_txns": {
                    "resource_type": "model",
                    "name": "net_txns",
                    "schema": "ANALYTICS",
                    "compiled_code": """
                        WITH base AS (
                            SELECT
                                TXN_ID AS transaction_id,
                                NVL(GROSS_AMT, 0) - NVL(TAX_AMT, 0) AS net_amount
                            FROM RAW_TXNS
                        )
                        SELECT transaction_id, net_amount FROM base
                    """,
                    "columns": {"transaction_id": {}, "net_amount": {}},
                }
            },
            "parent_map": {
                "model.ora.net_txns": ["source.ora.analytics.raw_txns"],
            },
        }

        res = extract_project_column_lineage(manifest)
        self.assertEqual(res.statuses[0].status, "complete")
        by_target: dict[str, list] = {}
        for e in res.edges:
            by_target.setdefault(e.target_column, []).append(e)

        self.assertEqual(by_target["transaction_id"][0].transformation_type, "renamed")
        self.assertEqual(by_target["transaction_id"][0].source_column, "TXN_ID")
        self.assertEqual(len(by_target["net_amount"]), 2)
        self.assertTrue(all(e.transformation_type == "derived" for e in by_target["net_amount"]))
        self.assertTrue(all("NVL" in (e.expression or "") for e in by_target["net_amount"]))

    def test_select_star_expansion_catalog_first_and_manifest_fallback(self):
        manifest = {
            "metadata": {"adapter_type": "oracle"},
            "sources": {
                "source.ora.raw.orders": {
                    "resource_type": "source",
                    "name": "orders",
                    "identifier": "ORDERS",
                    "schema": "RAW",
                    "columns": {
                        "ID": {"name": "ID"},
                        "STATUS": {"name": "STATUS"},
                    },
                }
            },
            "nodes": {
                "model.ora.stg_orders": {
                    "resource_type": "model",
                    "name": "stg_orders",
                    "schema": "STAGING",
                    "compiled_code": "SELECT * FROM RAW.ORDERS",
                    "columns": {},
                }
            },
            "parent_map": {"model.ora.stg_orders": ["source.ora.raw.orders"]},
        }

        # 1. Without catalog.json -> falls back to manifest.json source columns
        res_manifest_only = extract_project_column_lineage(manifest, catalog=None)
        self.assertEqual(res_manifest_only.statuses[0].status, "complete")
        cols_manifest = {e.target_column.lower() for e in res_manifest_only.edges}
        self.assertEqual(cols_manifest, {"id", "status"})

        # 2. With catalog.json adding an extra warehouse column -> expands all 3 columns
        catalog = {
            "sources": {
                "source.ora.raw.orders": {
                    "columns": {
                        "ID": {"type": "NUMBER"},
                        "STATUS": {"type": "VARCHAR2"},
                        "CREATED_AT": {"type": "TIMESTAMP"},
                    }
                }
            }
        }
        res_with_catalog = extract_project_column_lineage(manifest, catalog=catalog)
        self.assertEqual(res_with_catalog.statuses[0].status, "complete")
        cols_catalog = {e.target_column.lower() for e in res_with_catalog.edges}
        self.assertEqual(cols_catalog, {"id", "status", "created_at"})

        # 3. Missing columns in both manifest & catalog -> explicit unresolved_select_star warning
        manifest_empty_cols = {
            **manifest,
            "sources": {
                "source.ora.raw.orders": {
                    "resource_type": "source",
                    "name": "orders",
                    "identifier": "ORDERS",
                    "schema": "RAW",
                    "columns": {},
                }
            },
        }
        res_star_warn = extract_project_column_lineage(manifest_empty_cols, catalog=None)
        self.assertEqual(res_star_warn.statuses[0].status, "partial")
        self.assertEqual(res_star_warn.statuses[0].warning_code, "unresolved_select_star")

    def test_graceful_warnings_on_oracle_vendor_syntax_python_missing_compiled_and_unmapped(self):
        manifest = {
            "metadata": {"adapter_type": "oracle"},
            "sources": {
                "source.ora.raw.orders": {
                    "resource_type": "source",
                    "name": "orders",
                    "identifier": "ORDERS",
                    "schema": "RAW",
                    "columns": {"ID": {}},
                }
            },
            "nodes": {
                "model.ora.plsql_model": {
                    "resource_type": "model",
                    "name": "plsql_model",
                    "schema": "ANALYTICS",
                    "compiled_code": "BEGIN INSERT INTO TGT SELECT * FROM RAW.ORDERS; END;",
                    "columns": {},
                },
                "model.ora.merge_log_errors": {
                    "resource_type": "model",
                    "name": "merge_log_errors",
                    "schema": "ANALYTICS",
                    "compiled_code": (
                        "MERGE INTO TGT t USING RAW.ORDERS s ON (t.ID = s.ID) "
                        "WHEN MATCHED THEN UPDATE SET t.ID = s.ID "
                        "LOG ERRORS INTO ERR_LOG REJECT LIMIT UNLIMITED"
                    ),
                    "columns": {},
                },
                "model.ora.model_clause": {
                    "resource_type": "model",
                    "name": "model_clause",
                    "schema": "ANALYTICS",
                    "compiled_code": (
                        "SELECT COUNTRY, YEAR, SALES FROM RAW.ORDERS "
                        "MODEL PARTITION BY (COUNTRY) DIMENSION BY (YEAR) "
                        "MEASURES (SALES) RULES (SALES[2026] = SALES[2025] * 1.1)"
                    ),
                    "columns": {},
                },
                "model.ora.py_forecast": {
                    "resource_type": "model",
                    "name": "py_forecast",
                    "language": "python",
                    "original_file_path": "models/py_forecast.py",
                    "compiled_code": "def model(dbt, session): return dbt.ref('stg_orders')",
                    "columns": {},
                },
                "model.ora.parse_only": {
                    "resource_type": "model",
                    "name": "parse_only",
                    "schema": "ANALYTICS",
                    "raw_code": "SELECT * FROM {{ source('raw', 'orders') }}",
                    "columns": {},
                },
                "model.ora.hardcoded_table": {
                    "resource_type": "model",
                    "name": "hardcoded_table",
                    "schema": "ANALYTICS",
                    "compiled_code": (
                        "SELECT o.ID AS order_id, ext.GL_CODE "
                        "FROM RAW.ORDERS o JOIN LEGACY_ERP.GL_MAP ext ON o.ID = ext.ORDER_ID"
                    ),
                    "columns": {"order_id": {}, "gl_code": {}},
                },
            },
            "parent_map": {
                "model.ora.hardcoded_table": ["source.ora.raw.orders"],
            },
        }

        res = extract_project_column_lineage(manifest)
        st = {s.unique_id: s for s in res.statuses}

        self.assertEqual(st["model.ora.plsql_model"].status, "skipped")
        self.assertEqual(st["model.ora.plsql_model"].warning_code, "unsupported_oracle_syntax")

        self.assertEqual(st["model.ora.merge_log_errors"].status, "skipped")
        self.assertEqual(st["model.ora.merge_log_errors"].warning_code, "unsupported_oracle_syntax")

        self.assertEqual(st["model.ora.model_clause"].status, "skipped")
        self.assertEqual(st["model.ora.model_clause"].warning_code, "unsupported_oracle_syntax")

        self.assertEqual(st["model.ora.py_forecast"].status, "skipped")
        self.assertEqual(st["model.ora.py_forecast"].warning_code, "python_model")

        self.assertEqual(st["model.ora.parse_only"].status, "skipped")
        self.assertEqual(st["model.ora.parse_only"].warning_code, "missing_compiled_code")

        self.assertEqual(st["model.ora.hardcoded_table"].status, "partial")
        self.assertEqual(st["model.ora.hardcoded_table"].warning_code, "unmapped_table_reference")
        self.assertIn("gl_code", st["model.ora.hardcoded_table"].column_warnings)
        # Valid column still extracted alongside the partial warning
        hc_edges = {
            e.target_column: e
            for e in res.edges
            if e.target_node_id == "model.ora.hardcoded_table"
        }
        self.assertEqual(hc_edges["order_id"].source_node_id, "source.ora.raw.orders")
        self.assertEqual(hc_edges["gl_code"].transformation_type, "unknown")

    def test_cross_platform_size_and_budget_guards(self):
        manifest = {
            "metadata": {"adapter_type": "postgres"},
            "nodes": {
                "model.pg.huge_sql": {
                    "resource_type": "model",
                    "name": "huge_sql",
                    "compiled_code": "SELECT " + ("1 + " * 400) + "1 AS x",
                    "columns": {},
                }
            },
        }
        res_size = extract_project_column_lineage(manifest, max_sql_chars=100)
        self.assertEqual(res_size.statuses[0].status, "skipped")
        self.assertEqual(res_size.statuses[0].warning_code, "sql_too_large")

        res_budget = extract_project_column_lineage(manifest, max_total_seconds=0.0)
        self.assertEqual(res_budget.statuses[0].status, "skipped")
        self.assertEqual(res_budget.statuses[0].warning_code, "parse_timeout")

    def test_postgres_and_snowflake_smoke_and_deduplication(self):
        pg_manifest = {
            "metadata": {"adapter_type": "postgres"},
            "sources": {
                "source.pg.raw.payments": {
                    "resource_type": "source",
                    "name": "payments",
                    "database": "raw",
                    "schema": "public",
                    "columns": {"id": {}, "amount_cents": {}},
                }
            },
            "nodes": {
                "model.pg.stg_payments": {
                    "resource_type": "model",
                    "name": "stg_payments",
                    "database": "analytics",
                    "schema": "staging",
                    "compiled_code": (
                        "SELECT id AS payment_id, "
                        "(COALESCE(amount_cents, 0) + COALESCE(amount_cents, 0)) / 200.0 AS amount_usd "
                        "FROM raw.public.payments"
                    ),
                    "columns": {"payment_id": {}, "amount_usd": {}},
                }
            },
            "parent_map": {"model.pg.stg_payments": ["source.pg.raw.payments"]},
        }
        pg_res = extract_project_column_lineage(pg_manifest)
        self.assertEqual(pg_res.dialect, "postgres")
        self.assertEqual(pg_res.statuses[0].status, "complete")
        # Even though amount_cents appears twice in the expression, edges are deduplicated to 1 edge
        amt_edges = [e for e in pg_res.edges if e.target_column == "amount_usd"]
        self.assertEqual(len(amt_edges), 1)
        self.assertEqual(amt_edges[0].transformation_type, "derived")

        sf_manifest = {
            "metadata": {"adapter_type": "snowflake"},
            "sources": {
                "source.sf.raw.orders": {
                    "resource_type": "source",
                    "name": "orders",
                    "database": "RAW_DB",
                    "schema": "PUBLIC",
                    "columns": {"order_id": {}, "total_amt": {}},
                }
            },
            "nodes": {
                "model.sf.fct_orders": {
                    "resource_type": "model",
                    "name": "fct_orders",
                    "database": "ANALYTICS_DB",
                    "schema": "MARTS",
                    "compiled_code": "SELECT ORDER_ID, TOTAL_AMT AS REVENUE FROM RAW_DB.PUBLIC.ORDERS",
                    "columns": {"order_id": {}, "revenue": {}},
                }
            },
            "parent_map": {"model.sf.fct_orders": ["source.sf.raw.orders"]},
        }
        sf_catalog = {
            "sources": {
                "source.sf.raw.orders": {
                    "columns": {
                        "ORDER_ID": {"type": "NUMBER(38,0)"},
                        "TOTAL_AMT": {"type": "NUMBER(12,2)"},
                    }
                }
            }
        }
        sf_res = extract_project_column_lineage(sf_manifest, catalog=sf_catalog)
        self.assertEqual(sf_res.dialect, "snowflake")
        self.assertEqual(sf_res.statuses[0].status, "complete")
        sf_by_col = {e.target_column: e for e in sf_res.edges}
        self.assertEqual(sf_by_col["order_id"].transformation_type, "passthrough")
        self.assertEqual(sf_by_col["revenue"].transformation_type, "renamed")


class RecursiveLineageAndApiTests(unittest.TestCase):
    def test_diamond_dag_deduplication_and_truncation_cap(self):
        # Diamond DAG produces the same upstream edge at depth 2 and depth 3 -> keep shallowest depth
        rows = [
            {
                "source_node_id": "source.a",
                "source_column": "ID",
                "target_node_id": "model.b",
                "target_column": "order_id",
                "transformation_type": "renamed",
                "expression": None,
                "depth": 3,
            },
            {
                "source_node_id": "source.a",
                "source_column": "id",
                "target_node_id": "model.b",
                "target_column": "ORDER_ID",
                "transformation_type": "renamed",
                "expression": None,
                "depth": 2,
            },
        ]
        deduped, truncated = _dedupe_and_cap_edges(rows, max_edges=10, scan_limit=100)
        self.assertFalse(truncated)
        self.assertEqual(len(deduped), 1)
        self.assertEqual(deduped[0]["depth"], 2)

        # Exceeding max_edges sets truncated=True
        many_rows = [
            {
                "source_node_id": f"model.n{i}",
                "source_column": "c",
                "target_node_id": "model.target",
                "target_column": f"c{i}",
                "transformation_type": "passthrough",
                "expression": None,
                "depth": 1,
            }
            for i in range(5)
        ]
        capped, is_trunc = _dedupe_and_cap_edges(many_rows, max_edges=3, scan_limit=100)
        self.assertTrue(is_trunc)
        self.assertEqual(len(capped), 3)

    def test_column_lineage_endpoint_auth_validation_cycle_sql_and_inherited_description(self):
        pid = str(uuid.uuid4())
        other_pid = str(uuid.uuid4())

        # 1. Unauthenticated request -> 401
        status, _, _ = asyncio.run(
            _call_asgi(
                "GET",
                f"/v1/projects/{pid}/nodes/model.demo.fct_orders/columns/customer_id/lineage",
            )
        )
        self.assertEqual(status, 401)

        executed_sqls: list[str] = []

        @contextmanager
        def _fake_auth_db():
            class _AuthConn:
                def execute(self, *_a, **_kw):
                    class _Cur:
                        def fetchone(self):
                            return {
                                "id": uuid.UUID(pid),
                                "name": "demo",
                                "slack_webhook_url": None,
                                "scope": "read",
                            }

                    return _Cur()

            yield _AuthConn()

        @contextmanager
        def _fake_read_db():
            class _ReadConn:
                def execute(self, sql, params=None):
                    executed_sqls.append(sql)

                    class _Cur:
                        def fetchone(self):
                            if "FROM catalog_nodes" in sql:
                                return {
                                    "unique_id": "model.demo.fct_orders",
                                    "resource_type": "model",
                                    "name": "fct_orders",
                                    "database_name": "analytics",
                                    "schema_name": "marts",
                                    "columns": {
                                        "customer_id": {
                                            "name": "customer_id",
                                            "type": "NUMBER",
                                            "description": "",
                                        }
                                    },
                                }
                            if "FROM column_lineage_status" in sql:
                                return {
                                    "status": "complete",
                                    "dialect": "oracle",
                                    "warning_code": None,
                                    "warning_message": None,
                                    "column_warnings": {},
                                }
                            return None

                        def fetchall(self):
                            if "WITH RECURSIVE up_lineage" in sql:
                                return [
                                    {
                                        "source_node_id": "model.demo.stg_orders",
                                        "source_column": "customer_id",
                                        "target_node_id": "model.demo.fct_orders",
                                        "target_column": "customer_id",
                                        "transformation_type": "passthrough",
                                        "expression": None,
                                        "depth": 1,
                                    },
                                    {
                                        "source_node_id": "source.demo.raw.orders",
                                        "source_column": "CUSTOMER_ID",
                                        "target_node_id": "model.demo.stg_orders",
                                        "target_column": "customer_id",
                                        "transformation_type": "passthrough",
                                        "expression": None,
                                        "depth": 2,
                                    },
                                ]
                            if "WITH RECURSIVE down_lineage" in sql:
                                return []
                            if "FROM column_lineage_edges" in sql:
                                return [
                                    {
                                        "source_node_id": "model.demo.stg_orders",
                                        "source_column": "customer_id",
                                        "target_column": "customer_id",
                                        "transformation_type": "passthrough",
                                        "expression": None,
                                    }
                                ]
                            if "WHERE project_id = %s AND unique_id = ANY(%s)" in sql:
                                return [
                                    {
                                        "unique_id": "model.demo.fct_orders",
                                        "name": "fct_orders",
                                        "resource_type": "model",
                                        "schema_name": "marts",
                                        "columns": {"customer_id": {"description": ""}},
                                    },
                                    {
                                        "unique_id": "model.demo.stg_orders",
                                        "name": "stg_orders",
                                        "resource_type": "model",
                                        "schema_name": "staging",
                                        "columns": {
                                            "customer_id": {
                                                "description": "Foreign key to customers"
                                            }
                                        },
                                    },
                                    {
                                        "unique_id": "source.demo.raw.orders",
                                        "name": "orders",
                                        "resource_type": "source",
                                        "schema_name": "raw",
                                        "columns": {
                                            "CUSTOMER_ID": {
                                                "description": "Raw customer ID"
                                            }
                                        },
                                    },
                                ]
                            return []

                    return _Cur()

            yield _ReadConn()

        with patch("app.security.get_db", side_effect=_fake_auth_db), patch(
            "app.routers.read.get_db", side_effect=_fake_read_db
        ):
            # 2. Cross-project denied -> 403
            status, _, _ = asyncio.run(
                _call_asgi(
                    "GET",
                    f"/v1/projects/{other_pid}/nodes/model.demo.fct_orders/columns/customer_id/lineage",
                    headers={"X-API-Key": "dbtp_ro_valid"},
                )
            )
            self.assertEqual(status, 403)

            # 3. Invalid max_depth -> 422
            status, _, _ = asyncio.run(
                _call_asgi(
                    "GET",
                    f"/v1/projects/{pid}/nodes/model.demo.fct_orders/columns/customer_id/lineage?max_depth=99",
                    headers={"X-API-Key": "dbtp_ro_valid"},
                )
            )
            self.assertEqual(status, 422)

            # 4. Valid read-only key returns multi-hop lineage & nearest inherited description
            status, _, body = asyncio.run(
                _call_asgi(
                    "GET",
                    f"/v1/projects/{pid}/nodes/model.demo.fct_orders/columns/customer_id/lineage",
                    headers={"X-API-Key": "dbtp_ro_valid"},
                )
            )
            self.assertEqual(status, 200)
            payload = json.loads(body)
            self.assertEqual(payload["column"]["transformation_type"], "passthrough")
            self.assertEqual(
                payload["column"]["inherited_description"], "Foreign key to customers"
            )
            self.assertEqual(payload["column"]["inherited_from_node"], "model.demo.stg_orders")
            self.assertEqual(payload["column"]["inherited_from_column"], "customer_id")
            self.assertEqual(len(payload["upstream"]["edges"]), 2)
            self.assertFalse(payload["truncated"])

            # Verify recursive SQL uses lower()-normalized cycle protection
            recursive_sqls = [s for s in executed_sqls if "WITH RECURSIVE" in s]
            self.assertEqual(len(recursive_sqls), 2)
            for q in recursive_sqls:
                self.assertIn("lower(", q)
                self.assertIn("ANY(", q)

    def test_node_detail_uses_single_batched_cte_for_inherited_descriptions(self):
        pid = str(uuid.uuid4())
        batched_cte_calls = 0

        @contextmanager
        def _fake_auth_db():
            class _AuthConn:
                def execute(self, *_a, **_kw):
                    class _Cur:
                        def fetchone(self):
                            return {
                                "id": uuid.UUID(pid),
                                "name": "demo",
                                "slack_webhook_url": None,
                                "scope": "read",
                            }

                    return _Cur()

            yield _AuthConn()

        @contextmanager
        def _fake_read_db():
            class _ReadConn:
                def execute(self, sql, params=None):
                    nonlocal batched_cte_calls
                    if "WITH RECURSIVE upstream_walk" in sql:
                        batched_cte_calls += 1

                    class _Cur:
                        def fetchone(self):
                            if "FROM catalog_nodes" in sql:
                                return {
                                    "unique_id": "model.demo.fct_orders",
                                    "resource_type": "model",
                                    "name": "fct_orders",
                                    "package_name": "demo",
                                    "database_name": "analytics",
                                    "schema_name": "marts",
                                    "description": "Orders fact",
                                    "compiled_code": "SELECT order_id, customer_id, status FROM stg_orders",
                                    "columns": {
                                        "order_id": {"name": "order_id", "description": "PK"},
                                        "customer_id": {"name": "customer_id", "description": ""},
                                        "status": {"name": "status", "description": ""},
                                    },
                                    "parents": ["model.demo.stg_orders"],
                                    "children": [],
                                    "updated_at": "2026-12-20T00:00:00Z",
                                }
                            if "FROM column_lineage_status" in sql:
                                return {
                                    "status": "complete",
                                    "dialect": "oracle",
                                    "warning_code": None,
                                    "warning_message": None,
                                    "column_warnings": {},
                                }
                            return None

                        def fetchall(self):
                            if "WITH RECURSIVE upstream_walk" in sql:
                                return [
                                    {
                                        "root_col_lower": "customer_id",
                                        "source_node_id": "model.demo.stg_orders",
                                        "source_node_name": "stg_orders",
                                        "matched_column": "customer_id",
                                        "inherited_description": "Customer FK",
                                        "depth": 1,
                                    },
                                    {
                                        "root_col_lower": "status",
                                        "source_node_id": "source.demo.raw.orders",
                                        "source_node_name": "orders",
                                        "matched_column": "STATUS",
                                        "inherited_description": "Raw order status",
                                        "depth": 2,
                                    },
                                ]
                            if "FROM column_lineage_edges" in sql and "GROUP BY" not in sql:
                                return [
                                    {
                                        "source_node_id": "model.demo.stg_orders",
                                        "source_column": "customer_id",
                                        "target_column": "customer_id",
                                        "transformation_type": "passthrough",
                                        "expression": None,
                                    },
                                    {
                                        "source_node_id": "model.demo.stg_orders",
                                        "source_column": "status",
                                        "target_column": "status",
                                        "transformation_type": "passthrough",
                                        "expression": None,
                                    },
                                ]
                            return []

                    return _Cur()

            yield _ReadConn()

        with patch("app.security.get_db", side_effect=_fake_auth_db), patch(
            "app.routers.read.get_db", side_effect=_fake_read_db
        ):
            status, _, body = asyncio.run(
                _call_asgi(
                    "GET",
                    f"/v1/projects/{pid}/nodes/model.demo.fct_orders",
                    headers={"X-API-Key": "dbtp_ro_valid"},
                )
            )
            self.assertEqual(status, 200)
            # Only ONE batched recursive CTE executed for both undocumented columns
            self.assertEqual(batched_cte_calls, 1)
            payload = json.loads(body)
            summary = payload["column_lineage_summary"]
            self.assertEqual(summary["customer_id"]["inherited_description"], "Customer FK")
            self.assertEqual(summary["status"]["inherited_description"], "Raw order status")

    def test_reingest_replaces_stale_cll_and_upload_survives_cll_crash(self):
        executed: list[str] = []
        committed = False

        @contextmanager
        def _fake_db():
            class _Cursor:
                def __enter__(self):
                    return self

                def __exit__(self, *_a):
                    return False

                def executemany(self, sql, rows):
                    executed.append(f"EXECUTEMANY:{len(rows)}:{sql.strip()[:50]}")

            class _Conn:
                def cursor(self):
                    return _Cursor()

                def execute(self, sql, params=None):
                    executed.append(f"EXEC:{sql.strip()[:60]}")

                    class _Cur:
                        def fetchone(self):
                            return {"id": uuid.uuid4()}

                    return _Cur()

                def commit(self):
                    nonlocal committed
                    committed = True

            yield _Conn()

        manifest_bytes = json.dumps(
            {
                "metadata": {"adapter_type": "oracle"},
                "sources": {
                    "source.ora.raw.orders": {
                        "resource_type": "source",
                        "name": "orders",
                        "schema": "RAW",
                        "columns": {"ID": {}},
                    }
                },
                "nodes": {
                    "model.ora.stg_orders": {
                        "resource_type": "model",
                        "name": "stg_orders",
                        "schema": "STAGING",
                        "compiled_code": "SELECT ID AS order_id FROM RAW.ORDERS",
                        "columns": {"order_id": {}},
                    }
                },
                "parent_map": {"model.ora.stg_orders": ["source.ora.raw.orders"]},
                "child_map": {"source.ora.raw.orders": ["model.ora.stg_orders"]},
            }
        ).encode("utf-8")

        # 1. Normal ingest replaces stale CLL tables cleanly inside the same transaction
        with patch("app.main.get_db", side_effect=_fake_db):
            nodes_upserted, _, _, _, _, cll_edges, cll_warns = _parse_and_store_artifacts(
                uuid.uuid4(), manifest_bytes, None, None, prune=True
            )
            self.assertEqual(nodes_upserted, 2)
            self.assertEqual(cll_edges, 1)
            self.assertEqual(cll_warns, 0)
            self.assertTrue(committed)
            self.assertTrue(any("DELETE FROM column_lineage_edges" in s for s in executed))
            self.assertTrue(any("DELETE FROM column_lineage_status" in s for s in executed))

        # 2. If CLL extractor unexpectedly throws, manifest ingestion still commits cleanly
        committed = False
        with patch("app.main.get_db", side_effect=_fake_db), patch(
            "app.main.extract_project_column_lineage", side_effect=RuntimeError("boom")
        ):
            nodes_upserted, _, _, _, _, cll_edges, cll_warns = _parse_and_store_artifacts(
                uuid.uuid4(), manifest_bytes, None, None, prune=True
            )
            self.assertEqual(nodes_upserted, 2)
            self.assertEqual(cll_edges, 0)
            self.assertEqual(cll_warns, 0)
            self.assertTrue(committed)


if __name__ == "__main__":
    unittest.main()
