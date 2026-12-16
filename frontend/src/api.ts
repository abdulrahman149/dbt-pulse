export const API_BASE = (
  import.meta.env.VITE_API_BASE || "http://127.0.0.1:8000"
).replace(/\/+$/, "");

const SESSION_API_KEY = "dbt-pulse-api-key";
const SESSION_PROJECT_ID = "dbt-pulse-project-id";
const SESSION_PROJECT_NAME = "dbt-pulse-project-name";
const SESSION_PROJECT_SCOPE = "dbt-pulse-project-scope";

export type KeyScope = "read" | "write";

export interface ProjectConnection {
  apiKey: string;
  projectId: string;
  projectName: string | null;
  scope?: KeyScope;
}

export function loadStoredConnection(): ProjectConnection | null {
  try {
    const devApiKey = import.meta.env.DEV ? import.meta.env.VITE_API_KEY || "" : "";
    const devProjectId = import.meta.env.DEV ? import.meta.env.VITE_PROJECT_ID || "" : "";
    const apiKey = window.sessionStorage.getItem(SESSION_API_KEY) || devApiKey;
    const projectId = window.sessionStorage.getItem(SESSION_PROJECT_ID) || devProjectId;
    const projectName = window.sessionStorage.getItem(SESSION_PROJECT_NAME);
    const rawScope = window.sessionStorage.getItem(SESSION_PROJECT_SCOPE);
    const scope: KeyScope | undefined =
      rawScope === "read" || rawScope === "write" ? rawScope : undefined;
    if (apiKey.trim() && projectId.trim()) {
      return {
        apiKey: apiKey.trim(),
        projectId: projectId.trim(),
        projectName: projectName || null,
        scope,
      };
    }
  } catch {
    // ignore storage access issues
  }
  return null;
}

export function saveStoredConnection(conn: ProjectConnection): void {
  try {
    window.sessionStorage.setItem(SESSION_API_KEY, conn.apiKey);
    window.sessionStorage.setItem(SESSION_PROJECT_ID, conn.projectId);
    if (conn.projectName) {
      window.sessionStorage.setItem(SESSION_PROJECT_NAME, conn.projectName);
    } else {
      window.sessionStorage.removeItem(SESSION_PROJECT_NAME);
    }
    if (conn.scope) {
      window.sessionStorage.setItem(SESSION_PROJECT_SCOPE, conn.scope);
    } else {
      window.sessionStorage.removeItem(SESSION_PROJECT_SCOPE);
    }
  } catch {
    // ignore storage access issues
  }
}

export function clearStoredConnection(): void {
  try {
    window.sessionStorage.removeItem(SESSION_API_KEY);
    window.sessionStorage.removeItem(SESSION_PROJECT_ID);
    window.sessionStorage.removeItem(SESSION_PROJECT_NAME);
    window.sessionStorage.removeItem(SESSION_PROJECT_SCOPE);
  } catch {
    // ignore storage access issues
  }
}

export interface ProjectInfo {
  project_id: string;
  name: string;
  scope?: KeyScope;
}

export interface CatalogItem {
  unique_id: string;
  resource_type: string;
  name: string;
  package_name: string | null;
  database_name: string | null;
  schema_name: string | null;
  description: string;
  parent_count: number | null;
  child_count: number | null;
  updated_at: string;
}

export interface NodeColumnMeta {
  name?: string;
  type?: string;
  description?: string;
}

export interface NodeDetail extends CatalogItem {
  compiled_code: string | null;
  columns: Record<string, NodeColumnMeta>;
  parents: string[];
  children: string[];
}

export interface NodeRunHistoryItem {
  run_id: string;
  invocation_id: string;
  command: string | null;
  generated_at: string;
  status: string;
  execution_time: number | null;
  message: string | null;
  rows_affected: number | null;
}

export interface RunSummary {
  id: string;
  invocation_id: string;
  dbt_version: string | null;
  command: string | null;
  elapsed_time: number | null;
  status: string;
  generated_at: string;
  total_nodes: number;
  passed_nodes?: number;
  failed_nodes: number;
  warn_nodes?: number;
  skipped_nodes?: number;
}

export interface LineageNode {
  unique_id: string;
  resource_type: string;
  name: string;
  database_name: string | null;
  schema_name: string | null;
  description: string;
  parents: string[];
  children: string[];
}

export interface RunNodeResult {
  unique_id: string;
  status: string;
  execution_time: number | null;
  message: string | null;
  rows_affected: number | null;
}

export interface IngestResponse {
  status: string;
  nodes_upserted: number;
  run_id: string | null;
  results_inserted: number;
}

function authHeaders(apiKey: string): HeadersInit {
  return { "X-API-Key": apiKey };
}

export async function fetchCurrentProject(apiKey: string): Promise<ProjectInfo> {
  const res = await fetch(`${API_BASE}/v1/project`, {
    headers: authHeaders(apiKey),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(errBody?.detail || `Authentication failed (${res.status})`);
  }
  return res.json();
}

export async function fetchCatalog(
  projectId: string,
  apiKey: string,
  q = "",
  resourceType = "",
  limit = 1000,
  offset = 0
): Promise<CatalogItem[]> {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (resourceType) params.set("resource_type", resourceType);
  if (limit) params.set("limit", String(limit));
  if (offset > 0) params.set("offset", String(offset));
  const res = await fetch(
    `${API_BASE}/v1/projects/${encodeURIComponent(projectId)}/catalog?${params}`,
    { headers: authHeaders(apiKey) }
  );
  if (!res.ok) throw new Error(`Failed to load catalog (${res.status})`);
  const data = await res.json();
  return data.items ?? [];
}

export async function fetchLineage(
  projectId: string,
  apiKey: string
): Promise<LineageNode[]> {
  const res = await fetch(
    `${API_BASE}/v1/projects/${encodeURIComponent(projectId)}/lineage`,
    { headers: authHeaders(apiKey) }
  );
  if (!res.ok) throw new Error(`Failed to load lineage (${res.status})`);
  const data = await res.json();
  return data.nodes ?? [];
}

export async function fetchNodeDetail(
  projectId: string,
  apiKey: string,
  uniqueId: string
): Promise<{
  node: NodeDetail;
  recent_runs: NodeRunHistoryItem[];
}> {
  const res = await fetch(
    `${API_BASE}/v1/projects/${encodeURIComponent(projectId)}/nodes/${encodeURIComponent(uniqueId)}`,
    { headers: authHeaders(apiKey) }
  );
  if (!res.ok) throw new Error(`Failed to load node detail (${res.status})`);
  return res.json();
}

export async function fetchRuns(
  projectId: string,
  apiKey: string,
  limit = 50
): Promise<RunSummary[]> {
  const res = await fetch(
    `${API_BASE}/v1/projects/${encodeURIComponent(projectId)}/runs?limit=${encodeURIComponent(String(limit))}`,
    { headers: authHeaders(apiKey) }
  );
  if (!res.ok) throw new Error(`Failed to load runs (${res.status})`);
  const data = await res.json();
  return data.runs ?? [];
}

export async function fetchRunDetail(
  projectId: string,
  apiKey: string,
  runId: string
): Promise<{
  run: RunSummary;
  results: RunNodeResult[];
}> {
  const res = await fetch(
    `${API_BASE}/v1/projects/${encodeURIComponent(projectId)}/runs/${encodeURIComponent(runId)}`,
    { headers: authHeaders(apiKey) }
  );
  if (!res.ok) throw new Error(`Failed to load run detail (${res.status})`);
  return res.json();
}

export async function ingestArtifacts(params: {
  apiKey: string;
  manifest?: File | null;
  runResults?: File | null;
  catalog?: File | null;
}): Promise<IngestResponse> {
  const form = new FormData();
  if (params.manifest) form.append("manifest", params.manifest);
  if (params.runResults) form.append("run_results", params.runResults);
  if (params.catalog) form.append("catalog", params.catalog);

  const res = await fetch(`${API_BASE}/v1/ingest`, {
    method: "POST",
    headers: authHeaders(params.apiKey),
    body: form,
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(errBody?.detail || `Ingest failed (${res.status})`);
  }
  return res.json();
}

/* ==========================================================================
   Rich Offline Demo Preview Dataset (only activated manually if API offline)
   ========================================================================== */
export const DEMO_NODE_DETAILS: Record<string, NodeDetail> = {
  "source.demo_shop.raw.orders": {
    unique_id: "source.demo_shop.raw.orders",
    resource_type: "source",
    name: "orders",
    package_name: "demo_shop",
    database_name: "raw",
    schema_name: "public",
    description: "Raw ecommerce orders replicated every 15 minutes from Postgres production.",
    parent_count: 0,
    child_count: 1,
    updated_at: new Date(Date.now() - 1000 * 60 * 14).toISOString(),
    compiled_code: null,
    columns: {
      id: { name: "id", type: "BIGINT", description: "Source order identifier" },
      customer_id: { name: "customer_id", type: "BIGINT", description: "Foreign key to customers" },
      status: { name: "status", type: "VARCHAR", description: "Raw fulfillment status" },
      created_at: { name: "created_at", type: "TIMESTAMPTZ", description: "Order creation timestamp in UTC" },
    },
    parents: [],
    children: ["model.demo_shop.stg_orders"],
  },
  "source.demo_shop.raw.payments": {
    unique_id: "source.demo_shop.raw.payments",
    resource_type: "source",
    name: "payments",
    package_name: "demo_shop",
    database_name: "raw",
    schema_name: "stripe",
    description: "Stripe payment intents and settlement events streamed via CDC.",
    parent_count: 0,
    child_count: 1,
    updated_at: new Date(Date.now() - 1000 * 60 * 14).toISOString(),
    compiled_code: null,
    columns: {
      payment_id: { name: "payment_id", type: "VARCHAR", description: "Stripe payment intent ID" },
      order_id: { name: "order_id", type: "BIGINT", description: "Linked order ID" },
      amount_cents: { name: "amount_cents", type: "INTEGER", description: "Captured amount in minor units" },
      currency: { name: "currency", type: "VARCHAR(3)", description: "ISO-4217 currency code" },
    },
    parents: [],
    children: ["model.demo_shop.stg_payments"],
  },
  "source.demo_shop.raw.customers": {
    unique_id: "source.demo_shop.raw.customers",
    resource_type: "source",
    name: "customers",
    package_name: "demo_shop",
    database_name: "raw",
    schema_name: "public",
    description: "Customer directory synced from the core identity database.",
    parent_count: 0,
    child_count: 1,
    updated_at: new Date(Date.now() - 1000 * 60 * 14).toISOString(),
    compiled_code: null,
    columns: {
      id: { name: "id", type: "BIGINT", description: "Customer primary key" },
      email: { name: "email", type: "VARCHAR", description: "Normalized email address" },
      segment: { name: "segment", type: "VARCHAR", description: "Account tier" },
    },
    parents: [],
    children: ["model.demo_shop.stg_customers"],
  },
  "model.demo_shop.stg_orders": {
    unique_id: "model.demo_shop.stg_orders",
    resource_type: "model",
    name: "stg_orders",
    package_name: "demo_shop",
    database_name: "analytics",
    schema_name: "staging",
    description: "Cleaned raw orders with standardized UTC timestamps and deduplicated keys.",
    parent_count: 1,
    child_count: 2,
    updated_at: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    compiled_code: `WITH source AS (
    SELECT * FROM raw.public.orders
),

renamed AS (
    SELECT
        id AS order_id,
        customer_id,
        LOWER(TRIM(status)) AS status,
        CAST(created_at AS TIMESTAMP) AS ordered_at
    FROM source
    WHERE id IS NOT NULL
)

SELECT * FROM renamed`,
    columns: {
      order_id: { name: "order_id", type: "BIGINT", description: "Primary key for orders" },
      customer_id: { name: "customer_id", type: "BIGINT", description: "Associated customer ID" },
      status: { name: "status", type: "VARCHAR", description: "Normalized order lifecycle status" },
      ordered_at: { name: "ordered_at", type: "TIMESTAMP", description: "Standardized UTC order timestamp" },
    },
    parents: ["source.demo_shop.raw.orders"],
    children: ["model.demo_shop.fct_orders", "model.demo_shop.dim_customers"],
  },
  "model.demo_shop.stg_payments": {
    unique_id: "model.demo_shop.stg_payments",
    resource_type: "model",
    name: "stg_payments",
    package_name: "demo_shop",
    database_name: "analytics",
    schema_name: "staging",
    description: "Normalized Stripe payments converted from cents to USD decimal values.",
    parent_count: 1,
    child_count: 1,
    updated_at: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    compiled_code: `SELECT
    payment_id,
    order_id,
    ROUND(amount_cents / 100.0, 2) AS payment_amount_usd,
    UPPER(currency) AS currency
FROM raw.stripe.payments
WHERE amount_cents > 0`,
    columns: {
      payment_id: { name: "payment_id", type: "VARCHAR", description: "Unique Stripe payment ID" },
      order_id: { name: "order_id", type: "BIGINT", description: "Order reference key" },
      payment_amount_usd: { name: "payment_amount_usd", type: "NUMERIC(12,2)", description: "Settled revenue in USD" },
      currency: { name: "currency", type: "VARCHAR(3)", description: "Uppercase currency code" },
    },
    parents: ["source.demo_shop.raw.payments"],
    children: ["model.demo_shop.fct_orders"],
  },
  "model.demo_shop.stg_customers": {
    unique_id: "model.demo_shop.stg_customers",
    resource_type: "model",
    name: "stg_customers",
    package_name: "demo_shop",
    database_name: "analytics",
    schema_name: "staging",
    description: "Cleaned customer records with standardized tier names.",
    parent_count: 1,
    child_count: 1,
    updated_at: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    compiled_code: `SELECT
    id AS customer_id,
    LOWER(email) AS email,
    COALESCE(segment, 'standard') AS customer_segment
FROM raw.public.customers`,
    columns: {
      customer_id: { name: "customer_id", type: "BIGINT", description: "Primary customer key" },
      email: { name: "email", type: "VARCHAR", description: "Lowercased contact email" },
      customer_segment: { name: "customer_segment", type: "VARCHAR", description: "Assigned pricing tier" },
    },
    parents: ["source.demo_shop.raw.customers"],
    children: ["model.demo_shop.dim_customers"],
  },
  "model.demo_shop.fct_orders": {
    unique_id: "model.demo_shop.fct_orders",
    resource_type: "model",
    name: "fct_orders",
    package_name: "demo_shop",
    database_name: "analytics",
    schema_name: "marts",
    description: "Final orders fact table joining order lifecycle with settled Stripe revenue metrics.",
    parent_count: 2,
    child_count: 1,
    updated_at: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
    compiled_code: `-- Joins staged orders with Stripe settlements
SELECT
    o.order_id,
    o.customer_id,
    o.status,
    o.ordered_at,
    SUM(p.amount) AS gross_revenue_usd,
    COUNT(p.payment_id) AS payment_count
FROM analytics.staging.stg_orders o
LEFT JOIN analytics.staging.stg_payments p
    ON o.order_id = p.order_id
GROUP BY 1, 2, 3, 4`,
    columns: {
      order_id: { name: "order_id", type: "BIGINT", description: "Primary key" },
      customer_id: { name: "customer_id", type: "BIGINT", description: "Customer dimension key" },
      gross_revenue_usd: { name: "gross_revenue_usd", type: "NUMERIC(12,2)", description: "Total order revenue in USD" },
      payment_count: { name: "payment_count", type: "INTEGER", description: "Count of settled payment rows" },
    },
    parents: ["model.demo_shop.stg_orders", "model.demo_shop.stg_payments"],
    children: ["test.demo_shop.not_null_fct_orders_order_id"],
  },
  "model.demo_shop.dim_customers": {
    unique_id: "model.demo_shop.dim_customers",
    resource_type: "model",
    name: "dim_customers",
    package_name: "demo_shop",
    database_name: "analytics",
    schema_name: "marts",
    description: "Customer 360 dimension table with lifetime order counts and first/latest activity dates.",
    parent_count: 2,
    child_count: 0,
    updated_at: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
    compiled_code: `SELECT
    c.customer_id,
    c.email,
    c.customer_segment,
    COUNT(o.order_id) AS lifetime_orders,
    MIN(o.ordered_at) AS first_order_at,
    MAX(o.ordered_at) AS last_order_at
FROM analytics.staging.stg_customers c
LEFT JOIN analytics.staging.stg_orders o
    ON c.customer_id = o.customer_id
GROUP BY 1, 2, 3`,
    columns: {
      customer_id: { name: "customer_id", type: "BIGINT", description: "Customer primary key" },
      customer_segment: { name: "customer_segment", type: "VARCHAR", description: "Customer tier" },
      lifetime_orders: { name: "lifetime_orders", type: "BIGINT", description: "Total historical orders placed" },
      first_order_at: { name: "first_order_at", type: "TIMESTAMP", description: "Timestamp of initial order" },
    },
    parents: ["model.demo_shop.stg_customers", "model.demo_shop.stg_orders"],
    children: [],
  },
  "test.demo_shop.not_null_fct_orders_order_id": {
    unique_id: "test.demo_shop.not_null_fct_orders_order_id",
    resource_type: "test",
    name: "not_null_fct_orders_order_id",
    package_name: "demo_shop",
    database_name: "analytics",
    schema_name: "dbt_test__audit",
    description: "Asserts that every row in fct_orders has a non-null order_id.",
    parent_count: 1,
    child_count: 0,
    updated_at: new Date(Date.now() - 1000 * 60 * 10).toISOString(),
    compiled_code: `SELECT order_id
FROM analytics.marts.fct_orders
WHERE order_id IS NULL`,
    columns: {},
    parents: ["model.demo_shop.fct_orders"],
    children: [],
  },
};

export const DEMO_CATALOG: CatalogItem[] = Object.values(DEMO_NODE_DETAILS);

export const DEMO_RUNS: RunSummary[] = [
  {
    id: "demo-run-004",
    invocation_id: "inv-demo-004",
    dbt_version: "1.12.0",
    command: "build",
    elapsed_time: 8.42,
    status: "error",
    generated_at: new Date(Date.now() - 1000 * 60 * 18).toISOString(),
    total_nodes: 6,
    passed_nodes: 4,
    failed_nodes: 1,
    warn_nodes: 0,
    skipped_nodes: 1,
  },
  {
    id: "demo-run-003",
    invocation_id: "inv-demo-003",
    dbt_version: "1.12.0",
    command: "build",
    elapsed_time: 6.95,
    status: "success",
    generated_at: new Date(Date.now() - 1000 * 60 * 60 * 4).toISOString(),
    total_nodes: 6,
    passed_nodes: 6,
    failed_nodes: 0,
    warn_nodes: 0,
    skipped_nodes: 0,
  },
  {
    id: "demo-run-002",
    invocation_id: "inv-demo-002",
    dbt_version: "1.12.0",
    command: "run",
    elapsed_time: 5.31,
    status: "success",
    generated_at: new Date(Date.now() - 1000 * 60 * 60 * 12).toISOString(),
    total_nodes: 5,
    passed_nodes: 5,
    failed_nodes: 0,
    warn_nodes: 0,
    skipped_nodes: 0,
  },
  {
    id: "demo-run-001",
    invocation_id: "inv-demo-001",
    dbt_version: "1.11.4",
    command: "test",
    elapsed_time: 3.18,
    status: "warn",
    generated_at: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString(),
    total_nodes: 4,
    passed_nodes: 3,
    failed_nodes: 0,
    warn_nodes: 1,
    skipped_nodes: 0,
  },
];

export const DEMO_RUN_RESULTS: Record<string, RunNodeResult[]> = {
  "demo-run-004": [
    {
      unique_id: "model.demo_shop.fct_orders",
      status: "error",
      execution_time: 3.12,
      message: "Database Error in model fct_orders: column p.amount does not exist. Hint: Perhaps you meant to reference column p.payment_amount_usd.",
      rows_affected: null,
    },
    {
      unique_id: "model.demo_shop.dim_customers",
      status: "success",
      execution_time: 2.18,
      message: "SELECT 4820",
      rows_affected: 4820,
    },
    {
      unique_id: "model.demo_shop.stg_orders",
      status: "success",
      execution_time: 1.45,
      message: "SELECT 12400",
      rows_affected: 12400,
    },
    {
      unique_id: "model.demo_shop.stg_payments",
      status: "success",
      execution_time: 0.96,
      message: "SELECT 15120",
      rows_affected: 15120,
    },
    {
      unique_id: "model.demo_shop.stg_customers",
      status: "success",
      execution_time: 0.54,
      message: "SELECT 4820",
      rows_affected: 4820,
    },
    {
      unique_id: "test.demo_shop.not_null_fct_orders_order_id",
      status: "skipped",
      execution_time: 0.0,
      message: "Skipped due to upstream error in model.demo_shop.fct_orders",
      rows_affected: null,
    },
  ],
  "demo-run-003": [
    { unique_id: "model.demo_shop.fct_orders", status: "success", execution_time: 2.41, message: "SELECT 12400", rows_affected: 12400 },
    { unique_id: "model.demo_shop.dim_customers", status: "success", execution_time: 1.88, message: "SELECT 4815", rows_affected: 4815 },
    { unique_id: "model.demo_shop.stg_orders", status: "success", execution_time: 1.21, message: "SELECT 12400", rows_affected: 12400 },
    { unique_id: "model.demo_shop.stg_payments", status: "success", execution_time: 0.82, message: "SELECT 15090", rows_affected: 15090 },
    { unique_id: "model.demo_shop.stg_customers", status: "success", execution_time: 0.44, message: "SELECT 4815", rows_affected: 4815 },
    { unique_id: "test.demo_shop.not_null_fct_orders_order_id", status: "pass", execution_time: 0.19, message: "PASS", rows_affected: 0 },
  ],
  "demo-run-002": [
    { unique_id: "model.demo_shop.fct_orders", status: "success", execution_time: 2.02, message: "SELECT 12110", rows_affected: 12110 },
    { unique_id: "model.demo_shop.dim_customers", status: "success", execution_time: 1.39, message: "SELECT 4790", rows_affected: 4790 },
    { unique_id: "model.demo_shop.stg_orders", status: "success", execution_time: 0.98, message: "SELECT 12110", rows_affected: 12110 },
    { unique_id: "model.demo_shop.stg_payments", status: "success", execution_time: 0.62, message: "SELECT 14800", rows_affected: 14800 },
    { unique_id: "model.demo_shop.stg_customers", status: "success", execution_time: 0.3, message: "SELECT 4790", rows_affected: 4790 },
  ],
  "demo-run-001": [
    { unique_id: "test.demo_shop.not_null_fct_orders_order_id", status: "warn", execution_time: 0.64, message: "WARN 3 rows", rows_affected: 3 },
    { unique_id: "model.demo_shop.stg_orders", status: "pass", execution_time: 0.89, message: "PASS", rows_affected: 0 },
    { unique_id: "model.demo_shop.stg_payments", status: "pass", execution_time: 0.84, message: "PASS", rows_affected: 0 },
    { unique_id: "model.demo_shop.dim_customers", status: "pass", execution_time: 0.81, message: "PASS", rows_affected: 0 },
  ],
};

export function getDemoNodeRecentRuns(uniqueId: string): NodeRunHistoryItem[] {
  const history: NodeRunHistoryItem[] = [];
  for (const run of DEMO_RUNS) {
    const match = (DEMO_RUN_RESULTS[run.id] || []).find((r) => r.unique_id === uniqueId);
    if (match) {
      history.push({
        run_id: run.id,
        invocation_id: run.invocation_id,
        command: run.command,
        generated_at: run.generated_at,
        status: match.status,
        execution_time: match.execution_time,
        message: match.message,
        rows_affected: match.rows_affected,
      });
    }
  }
  return history;
}
