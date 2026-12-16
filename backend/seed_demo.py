import json
from datetime import datetime, timedelta, timezone
from app.db import get_db

# Directed edges: (upstream_parent, downstream_child)
EDGES = [
    ("source.demo_shop.raw.orders", "model.demo_shop.stg_orders"),
    ("source.demo_shop.raw.payments", "model.demo_shop.stg_payments"),
    ("source.demo_shop.raw.customers", "model.demo_shop.stg_customers"),
    ("model.demo_shop.stg_orders", "model.demo_shop.int_order_payments"),
    ("model.demo_shop.stg_payments", "model.demo_shop.int_order_payments"),
    ("model.demo_shop.stg_orders", "model.demo_shop.int_customer_orders"),
    ("model.demo_shop.stg_customers", "model.demo_shop.int_customer_orders"),
    ("model.demo_shop.stg_customers", "model.demo_shop.dim_customers"),
    ("model.demo_shop.int_customer_orders", "model.demo_shop.dim_customers"),
    ("model.demo_shop.stg_orders", "model.demo_shop.fct_orders"),
    ("model.demo_shop.int_order_payments", "model.demo_shop.fct_orders"),
    ("model.demo_shop.fct_orders", "model.demo_shop.fct_daily_revenue"),
    ("model.demo_shop.dim_customers", "model.demo_shop.mart_cohort_retention"),
    ("model.demo_shop.fct_orders", "model.demo_shop.mart_cohort_retention"),
]

NODES = [
    # --- SOURCES ---
    {
        "unique_id": "source.demo_shop.raw.orders",
        "resource_type": "source",
        "name": "orders",
        "database_name": "raw",
        "schema_name": "public",
        "description": "Raw transactional orders replicated every 15 minutes from production Postgres.",
        "compiled_code": None,
        "columns": {
            "id": {"name": "id", "type": "BIGINT", "description": "Source order primary key"},
            "customer_id": {"name": "customer_id", "type": "BIGINT", "description": "Foreign key to raw.customers"},
            "status": {"name": "status", "type": "VARCHAR", "description": "Raw fulfillment state"},
            "created_at": {"name": "created_at", "type": "TIMESTAMP", "description": "UTC order creation timestamp"},
        },
    },
    {
        "unique_id": "source.demo_shop.raw.payments",
        "resource_type": "source",
        "name": "payments",
        "database_name": "raw",
        "schema_name": "public",
        "description": "Stripe charge and refund ledger synced via CDC.",
        "compiled_code": None,
        "columns": {
            "id": {"name": "id", "type": "BIGINT", "description": "Payment event ID"},
            "order_id": {"name": "order_id", "type": "BIGINT", "description": "Associated order ID"},
            "payment_method": {"name": "payment_method", "type": "VARCHAR", "description": "card, apple_pay, or bank_transfer"},
            "amount_cents": {"name": "amount_cents", "type": "BIGINT", "description": "Gross charge amount in cents"},
        },
    },
    {
        "unique_id": "source.demo_shop.raw.customers",
        "resource_type": "source",
        "name": "customers",
        "database_name": "raw",
        "schema_name": "public",
        "description": "Customer account profiles from the application database.",
        "compiled_code": None,
        "columns": {
            "id": {"name": "id", "type": "BIGINT", "description": "Customer primary key"},
            "email": {"name": "email", "type": "VARCHAR", "description": "Normalized customer email"},
            "country_code": {"name": "country_code", "type": "VARCHAR", "description": "ISO-2 billing country"},
            "signed_up_at": {"name": "signed_up_at", "type": "TIMESTAMP", "description": "Account registration timestamp"},
        },
    },
    # --- STAGING ---
    {
        "unique_id": "model.demo_shop.stg_orders",
        "resource_type": "model",
        "name": "stg_orders",
        "database_name": "analytics",
        "schema_name": "staging",
        "description": "Cleaned raw orders with standardized UTC timestamps and deduplicated IDs.",
        "compiled_code": (
            "SELECT\n"
            "    id AS order_id,\n"
            "    customer_id,\n"
            "    LOWER(status) AS order_status,\n"
            "    created_at::TIMESTAMP AS ordered_at\n"
            "FROM raw.public.orders\n"
            "WHERE id IS NOT NULL"
        ),
        "columns": {
            "order_id": {"name": "order_id", "type": "BIGINT", "description": "Primary key for orders"},
            "customer_id": {"name": "customer_id", "type": "BIGINT", "description": "Customer foreign key"},
            "order_status": {"name": "order_status", "type": "VARCHAR", "description": "Normalized lifecycle status"},
            "ordered_at": {"name": "ordered_at", "type": "TIMESTAMP", "description": "UTC timestamp when order was placed"},
        },
    },
    {
        "unique_id": "model.demo_shop.stg_payments",
        "resource_type": "model",
        "name": "stg_payments",
        "database_name": "analytics",
        "schema_name": "staging",
        "description": "Standardized payment records converting cents into USD decimals.",
        "compiled_code": (
            "SELECT\n"
            "    id AS payment_id,\n"
            "    order_id,\n"
            "    payment_method,\n"
            "    (amount_cents / 100.0)::NUMERIC(12,2) AS amount_usd\n"
            "FROM raw.public.payments\n"
            "WHERE status = 'succeeded'"
        ),
        "columns": {
            "payment_id": {"name": "payment_id", "type": "BIGINT", "description": "Primary key for payment events"},
            "order_id": {"name": "order_id", "type": "BIGINT", "description": "Foreign key to stg_orders"},
            "payment_method": {"name": "payment_method", "type": "VARCHAR", "description": "Checkout tender type"},
            "amount_usd": {"name": "amount_usd", "type": "NUMERIC(12,2)", "description": "Settled payment amount in USD"},
        },
    },
    {
        "unique_id": "model.demo_shop.stg_customers",
        "resource_type": "model",
        "name": "stg_customers",
        "database_name": "analytics",
        "schema_name": "staging",
        "description": "Deduplicated customer records with cleaned country codes.",
        "compiled_code": (
            "SELECT\n"
            "    id AS customer_id,\n"
            "    LOWER(TRIM(email)) AS email,\n"
            "    UPPER(country_code) AS country_code,\n"
            "    signed_up_at::DATE AS signup_date\n"
            "FROM raw.public.customers"
        ),
        "columns": {
            "customer_id": {"name": "customer_id", "type": "BIGINT", "description": "Primary key"},
            "email": {"name": "email", "type": "VARCHAR", "description": "Lowercased customer email"},
            "country_code": {"name": "country_code", "type": "VARCHAR", "description": "Uppercase ISO-2 country"},
            "signup_date": {"name": "signup_date", "type": "DATE", "description": "Date of customer registration"},
        },
    },
    # --- INTERMEDIATE ---
    {
        "unique_id": "model.demo_shop.int_order_payments",
        "resource_type": "model",
        "name": "int_order_payments",
        "database_name": "analytics",
        "schema_name": "intermediate",
        "description": "Aggregates multi-tender payments to one row per order_id.",
        "compiled_code": (
            "SELECT\n"
            "    o.order_id,\n"
            "    COUNT(p.payment_id) AS payment_count,\n"
            "    COALESCE(SUM(p.amount_usd), 0) AS total_paid_usd\n"
            "FROM analytics.staging.stg_orders o\n"
            "LEFT JOIN analytics.staging.stg_payments p ON o.order_id = p.order_id\n"
            "GROUP BY 1"
        ),
        "columns": {
            "order_id": {"name": "order_id", "type": "BIGINT", "description": "Order grain key"},
            "payment_count": {"name": "payment_count", "type": "INTEGER", "description": "Number of settled payments"},
            "total_paid_usd": {"name": "total_paid_usd", "type": "NUMERIC(12,2)", "description": "Total USD collected"},
        },
    },
    {
        "unique_id": "model.demo_shop.int_customer_orders",
        "resource_type": "model",
        "name": "int_customer_orders",
        "database_name": "analytics",
        "schema_name": "intermediate",
        "description": "Per-customer order frequency and first/last purchase timestamps.",
        "compiled_code": (
            "SELECT\n"
            "    c.customer_id,\n"
            "    MIN(o.ordered_at) AS first_order_at,\n"
            "    MAX(o.ordered_at) AS latest_order_at,\n"
            "    COUNT(o.order_id) AS lifetime_orders\n"
            "FROM analytics.staging.stg_customers c\n"
            "LEFT JOIN analytics.staging.stg_orders o ON c.customer_id = o.customer_id\n"
            "GROUP BY 1"
        ),
        "columns": {
            "customer_id": {"name": "customer_id", "type": "BIGINT", "description": "Customer grain key"},
            "first_order_at": {"name": "first_order_at", "type": "TIMESTAMP", "description": "First completed purchase"},
            "latest_order_at": {"name": "latest_order_at", "type": "TIMESTAMP", "description": "Most recent purchase"},
            "lifetime_orders": {"name": "lifetime_orders", "type": "INTEGER", "description": "Total order count"},
        },
    },
    # --- MARTS ---
    {
        "unique_id": "model.demo_shop.dim_customers",
        "resource_type": "model",
        "name": "dim_customers",
        "database_name": "analytics",
        "schema_name": "marts",
        "description": "Core customer dimension powering CRM segmentation and retention reporting.",
        "compiled_code": (
            "SELECT\n"
            "    c.customer_id,\n"
            "    c.country_code,\n"
            "    c.signup_date,\n"
            "    co.first_order_at,\n"
            "    COALESCE(co.lifetime_orders, 0) AS lifetime_orders\n"
            "FROM analytics.staging.stg_customers c\n"
            "LEFT JOIN analytics.intermediate.int_customer_orders co ON c.customer_id = co.customer_id"
        ),
        "columns": {
            "customer_id": {"name": "customer_id", "type": "BIGINT", "description": "Primary key"},
            "country_code": {"name": "country_code", "type": "VARCHAR", "description": "Customer billing country"},
            "signup_date": {"name": "signup_date", "type": "DATE", "description": "Registration date"},
            "lifetime_orders": {"name": "lifetime_orders", "type": "INTEGER", "description": "Total completed orders"},
        },
    },
    {
        "unique_id": "model.demo_shop.fct_orders",
        "resource_type": "model",
        "name": "fct_orders",
        "database_name": "analytics",
        "schema_name": "marts",
        "description": "Core orders fact table joining order status with settled payment revenue.",
        "compiled_code": (
            "SELECT\n"
            "    o.order_id,\n"
            "    o.customer_id,\n"
            "    o.order_status,\n"
            "    o.ordered_at,\n"
            "    p.total_paid_usd AS gross_revenue_usd\n"
            "FROM analytics.staging.stg_orders o\n"
            "LEFT JOIN analytics.intermediate.int_order_payments p ON o.order_id = p.order_id"
        ),
        "columns": {
            "order_id": {"name": "order_id", "type": "BIGINT", "description": "Primary key"},
            "customer_id": {"name": "customer_id", "type": "BIGINT", "description": "Foreign key to dim_customers"},
            "order_status": {"name": "order_status", "type": "VARCHAR", "description": "Order fulfillment status"},
            "gross_revenue_usd": {"name": "gross_revenue_usd", "type": "NUMERIC(12,2)", "description": "Total settled order revenue in USD"},
        },
    },
    {
        "unique_id": "model.demo_shop.fct_daily_revenue",
        "resource_type": "model",
        "name": "fct_daily_revenue",
        "database_name": "analytics",
        "schema_name": "marts",
        "description": "Executive daily GMV, order volume, and average order value rollup.",
        "compiled_code": (
            "SELECT\n"
            "    DATE_TRUNC('day', ordered_at)::DATE AS revenue_date,\n"
            "    COUNT(order_id) AS order_count,\n"
            "    SUM(gross_revenue_usd) AS daily_gmv_usd\n"
            "FROM analytics.marts.fct_orders\n"
            "WHERE order_status = 'completed'\n"
            "GROUP BY 1"
        ),
        "columns": {
            "revenue_date": {"name": "revenue_date", "type": "DATE", "description": "Calendar day (UTC)"},
            "order_count": {"name": "order_count", "type": "INTEGER", "description": "Completed orders on date"},
            "daily_gmv_usd": {"name": "daily_gmv_usd", "type": "NUMERIC(14,2)", "description": "Total completed GMV in USD"},
        },
    },
    {
        "unique_id": "model.demo_shop.mart_cohort_retention",
        "resource_type": "model",
        "name": "mart_cohort_retention",
        "database_name": "analytics",
        "schema_name": "marts",
        "description": "Monthly customer signup cohort retention matrix for board dashboards.",
        "compiled_code": (
            "SELECT\n"
            "    DATE_TRUNC('month', d.signup_date)::DATE AS cohort_month,\n"
            "    COUNT(DISTINCT f.customer_id) AS active_customers,\n"
            "    SUM(f.gross_revenue_usd) AS cohort_revenue_usd\n"
            "FROM analytics.marts.dim_customers d\n"
            "JOIN analytics.marts.fct_orders f ON d.customer_id = f.customer_id\n"
            "GROUP BY 1"
        ),
        "columns": {
            "cohort_month": {"name": "cohort_month", "type": "DATE", "description": "Signup cohort month"},
            "active_customers": {"name": "active_customers", "type": "INTEGER", "description": "Retained customers"},
            "cohort_revenue_usd": {"name": "cohort_revenue_usd", "type": "NUMERIC(14,2)", "description": "Total cohort revenue"},
        },
    },
]


def build_lineage_maps():
    parents_map = {n["unique_id"]: [] for n in NODES}
    children_map = {n["unique_id"]: [] for n in NODES}
    for parent, child in EDGES:
        parents_map[child].append(parent)
        children_map[parent].append(child)
    return parents_map, children_map


def seed():
    now = datetime.now(timezone.utc)
    parents_map, children_map = build_lineage_maps()

    with get_db() as conn:
        project = conn.execute(
            "SELECT id, name FROM projects WHERE name = 'demo-shop' LIMIT 1"
        ).fetchone()
        if not project:
            project = conn.execute("SELECT id, name FROM projects LIMIT 1").fetchone()
        if not project:
            raise RuntimeError("No project found in DB. Create 'demo-shop' first.")

        project_id = project["id"]
        print(f"Seeding project: {project['name']} ({project_id})")

        # Clear old demo rows for a clean slate
        conn.execute("DELETE FROM runs WHERE project_id = %s", (project_id,))
        conn.execute("DELETE FROM catalog_nodes WHERE project_id = %s", (project_id,))

        # 1. Insert 12 catalog nodes
        with conn.cursor() as cur:
            cur.executemany(
                """
                INSERT INTO catalog_nodes (
                    project_id, unique_id, resource_type, name, package_name,
                    database_name, schema_name, description, compiled_code,
                    columns, parents, children, updated_at
                )
                VALUES (%s, %s, %s, %s, 'demo_shop', %s, %s, %s, %s, %s::jsonb, %s, %s, %s)
                """,
                [
                    (
                        project_id,
                        n["unique_id"],
                        n["resource_type"],
                        n["name"],
                        n["database_name"],
                        n["schema_name"],
                        n["description"],
                        n["compiled_code"],
                        json.dumps(n["columns"]),
                        parents_map[n["unique_id"]],
                        children_map[n["unique_id"]],
                        now - timedelta(minutes=25),
                    )
                    for n in NODES
                ],
            )

        # 2. Insert 6 historical runs (4 green, 2 red; latest = 25 mins ago)
        model_timings = [
            ("model.demo_shop.stg_orders", 1.42, 48200),
            ("model.demo_shop.stg_payments", 1.18, 51900),
            ("model.demo_shop.stg_customers", 0.95, 19400),
            ("model.demo_shop.int_order_payments", 2.34, 48200),
            ("model.demo_shop.int_customer_orders", 1.87, 19400),
            ("model.demo_shop.dim_customers", 1.65, 19400),
            ("model.demo_shop.fct_orders", 3.48, 48200),
            ("model.demo_shop.fct_daily_revenue", 1.12, 730),
            ("model.demo_shop.mart_cohort_retention", 2.74, 36),
        ]

        runs_spec = [
            ("inv-prod-0812", now - timedelta(days=5), "success", 15.9, None),
            ("inv-prod-0813", now - timedelta(days=4), "success", 16.4, None),
            ("inv-prod-0814", now - timedelta(days=3), "success", 15.2, None),
            (
                "inv-prod-0815",
                now - timedelta(days=2),
                "error",
                11.6,
                ("model.demo_shop.stg_payments", "Database Error: null value in column 'amount_cents' violates not-null constraint"),
            ),
            ("inv-prod-0816", now - timedelta(days=1), "success", 16.9, None),
            (
                "inv-prod-0817",
                now - timedelta(minutes=25),
                "error",
                14.8,
                ("model.demo_shop.fct_orders", "Database Error: column p.total_paid_usd does not exist in relation int_order_payments"),
            ),
        ]

        for idx, (inv_id, gen_at, status, elapsed, failure) in enumerate(runs_spec):
            run_row = conn.execute(
                """
                INSERT INTO runs (
                    project_id, invocation_id, dbt_version, command,
                    elapsed_time, status, generated_at
                )
                VALUES (%s, %s, '1.12.0', 'build', %s, %s, %s)
                RETURNING id
                """,
                (project_id, inv_id, elapsed, status, gen_at),
            ).fetchone()
            run_id = run_row["id"]

            rows_to_insert = []
            failed_hit = False
            for uid, base_time, rows_aff in model_timings:
                jitter = ((idx % 3) - 1) * 0.12
                exec_time = round(max(0.4, base_time + jitter), 2)

                if failure and uid == failure[0]:
                    rows_to_insert.append((run_id, uid, "error", exec_time, failure[1], None))
                    failed_hit = True
                elif failed_hit and uid in {
                    "model.demo_shop.fct_daily_revenue",
                    "model.demo_shop.mart_cohort_retention",
                    "model.demo_shop.int_order_payments",
                    "model.demo_shop.fct_orders",
                }:
                    rows_to_insert.append((run_id, uid, "skipped", 0.0, "Skipped due to upstream failure", None))
                else:
                    rows_to_insert.append((run_id, uid, "success", exec_time, f"SELECT {rows_aff}", rows_aff))

            with conn.cursor() as cur:
                cur.executemany(
                    """
                    INSERT INTO run_results (run_id, unique_id, status, execution_time, message, rows_affected)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    rows_to_insert,
                )

        conn.commit()
        print("Done! Seeded 12 catalog nodes and 6 historical runs.")


if __name__ == "__main__":
    seed()