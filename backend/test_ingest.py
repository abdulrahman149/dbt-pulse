import json
import os

# Load from environment instead of hardcoding credentials in source code
API_KEY = os.getenv("DBT_PULSE_API_KEY", "")

manifest = {
    "nodes": {
        "model.demo_shop.stg_orders": {
            "resource_type": "model",
            "name": "stg_orders",
            "package_name": "demo_shop",
            "database": "analytics",
            "schema": "staging",
            "description": "Cleaned raw orders with standardized timestamps.",
            "compiled_code": "SELECT id AS order_id, customer_id, status, created_at FROM raw.orders",
            "columns": {
                "order_id": {"name": "order_id", "description": "Primary key"},
                "status": {"name": "status", "description": "Order lifecycle status"},
            },
        },
        "model.demo_shop.fct_orders": {
            "resource_type": "model",
            "name": "fct_orders",
            "package_name": "demo_shop",
            "database": "analytics",
            "schema": "marts",
            "description": "Final orders fact table with revenue metrics.",
            "compiled_code": "SELECT o.order_id, o.customer_id, p.amount FROM staging.stg_orders o LEFT JOIN staging.stg_payments p ON o.order_id = p.order_id",
            "columns": {
                "order_id": {"name": "order_id", "description": "Primary key"},
                "amount": {"name": "amount", "description": "Total order revenue in USD"},
            },
        },
    },
    "sources": {
        "source.demo_shop.raw.orders": {
            "resource_type": "source",
            "name": "orders",
            "package_name": "demo_shop",
            "database": "raw",
            "schema": "public",
            "description": "Raw orders table replicated from Postgres.",
            "columns": {},
        }
    },
    "parent_map": {
        "model.demo_shop.stg_orders": ["source.demo_shop.raw.orders"],
        "model.demo_shop.fct_orders": ["model.demo_shop.stg_orders"],
    },
    "child_map": {
        "source.demo_shop.raw.orders": ["model.demo_shop.stg_orders"],
        "model.demo_shop.stg_orders": ["model.demo_shop.fct_orders"],
        "model.demo_shop.fct_orders": [],
    },
}

run_results = {
    "metadata": {
        "dbt_version": "1.12.0",
        "generated_at": "2026-12-01T20:00:00Z",
        "invocation_id": "inv-demo-001",
    },
    "args": {"which": "build"},
    "elapsed_time": 4.82,
    "results": [
        {
            "unique_id": "model.demo_shop.stg_orders",
            "status": "success",
            "execution_time": 1.45,
            "message": "SELECT 12400",
            "adapter_response": {"rows_affected": 12400},
        },
        {
            "unique_id": "model.demo_shop.fct_orders",
            "status": "error",
            "execution_time": 3.12,
            "message": "Database Error: column p.amount does not exist",
            "adapter_response": {},
        },
    ],
}

with open("sample_manifest.json", "w") as f:
    json.dump(manifest, f)
with open("sample_run_results.json", "w") as f:
    json.dump(run_results, f)

print("Sample files written! Upload them via /docs or curl.")