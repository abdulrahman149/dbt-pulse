# dbt-pulse

**Lightweight, open-source observability, lineage, and documentation catalog for dbt Core.**

[![License: MIT](https://img.shields.io/badge/License-MIT-orange.svg)](./LICENSE)
[![Python 3.10+](https://img.shields.io/badge/python-3.10+-blue.svg)](https://www.python.org/)
[![React 19](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688.svg)](https://fastapi.tiangolo.com/)

---

## What is dbt-pulse?

**dbt-pulse** is a self-hostable web dashboard and ingestion API built for teams running **dbt Core** who want instant visibility into their models, lineage, documentation, and build health—without paying for dbt Cloud or maintaining a heavy enterprise data catalog.

Every time dbt runs (`dbt build`, `dbt run`, `dbt test`, `dbt docs generate`), it writes JSON artifacts into your `target/` folder. **dbt-pulse** ingests those artifacts (`manifest.json`, `run_results.json`, and optional `catalog.json`) and turns them into a fast, searchable studio for debugging failures, exploring lineage, and tracking model performance over time.

---

## What It Does

- **Project Overview** — At-a-glance health summary, pass-rate ring, build-history bar chart, runtime trend sparkline, documentation coverage percentage, slowest models, and active failure callouts.
- **Data Catalog & SQL Inspector** — Full-text PostgreSQL search across models, sources, seeds, snapshots, and tests, complete with column types/descriptions, syntax-highlighted compiled SQL, safe `dbt build --select` copy commands, and per-node run history.
- **Metadata-Only Column-Level Lineage (CLL)** — Zero warehouse credentials required. Parses compiled SQL at ingest time via `sqlglot` (prioritized for **Oracle**—supporting `SCHEMA.TABLE`, `(+)` outer joins, `NVL`, `DECODE`, `DUAL`, and `CONNECT BY`—plus Postgres, Snowflake, BigQuery, DuckDB, T-SQL, Redshift, Databricks/Spark, Trino, and MySQL) and traverses multi-hop upstream/downstream column lineage on read using PostgreSQL `WITH RECURSIVE` queries.
- **Documentation & Impact Exports** — Color-coded transformation badges (`Passthrough`, `Renamed`, `Derived`, `Source`, `Unknown`), syntax-highlighted SQL formula previews, automatic **inherited column descriptions** from the nearest documented upstream column with one-click **Copy `schema.yml` snippet**, explicit partial-lineage warnings, shareable column deep links (`?tab=catalog&node=...&col=...`), and one-click **Copy Markdown Table** / **Copy Mermaid Diagram** exports.
- **Interactive Lineage DAG** — Full project dependency graph powered by React Flow (`@xyflow/react`) with upstream/downstream blast-radius highlighting, clickable column chips to jump straight to column lineage, resource filtering, minimap navigation, and live latest-run status dots.
- **Run Explorer** — Historical timeline of every dbt invocation with pass/fail/warn/skip counts, full error stack traces, duration bars, and rows affected.
- **Slack Failure Alerts** — Sends formatted Slack Block Kit alerts automatically whenever a dbt build has failed models or tests.
- **Built for Speed & Ergonomics** — Keyboard-first Command Palette (`Ctrl+K` / `Cmd+K`), Warm Charcoal Dark & Archival Paper Light themes, drag-and-drop artifact upload modal, and a built-in **offline sample mode** so you can explore the UI immediately without setting up a database.

---

## How It Works

```mermaid
flowchart LR
    DBT["dbt Core (CI / Local)\nmanifest.json · run_results.json · catalog.json"]
    ACT["GitHub Action (action.yml)\nor UI / curl Upload (gzip)"]
    API["FastAPI Backend\nPOST /v1/ingest · /v1/projects/*"]
    PG[("PostgreSQL 16\ncatalog_nodes · column_lineage_* · runs")]
    UI["React + TypeScript Dashboard\nOverview · Catalog · Lineage · Runs"]
    SLK["Slack Block Kit Alert\n(on build failure)"]

    DBT --> ACT --> API
    API --> PG
    PG --> API --> UI
    API -. "failed nodes" .-> SLK
```

1. **Extract & Compress:** After your dbt run finishes, `action.yml` (or the UI Upload modal / `curl`) gzips `manifest.json`, `run_results.json`, and optional `catalog.json` and POSTs them to `POST /v1/ingest` using your project's **ingest key** (`dbtp_...`).
2. **Parse & Store:** The FastAPI backend validates payload size and gzip bounds, merges warehouse column types from `catalog.json` case-insensitively with `manifest.json` descriptions, extracts 1-hop column-level lineage & transformation formulas via `sqlglot` (with explicit partial-lineage warnings and zero warehouse connections), upserts the catalog & lineage graph into PostgreSQL, records run timings/errors, and prunes deleted models.
3. **Alert & Explore:** If any nodes failed and a Slack webhook is configured, an async Block Kit alert fires automatically. Team members connect to the React dashboard with a **read-only key** (`dbtp_ro_...`) to search models, trace lineage, and debug errors.

### Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | Python 3.10+, FastAPI, Uvicorn, `psycopg` v3, `sqlglot[c]` |
| **Database** | PostgreSQL 16 (JSONB columns, `TSVECTOR` GIN full-text search) |
| **Frontend** | React 19, TypeScript, Vite, `@xyflow/react`, `lucide-react` |
| **CI Integration** | Composite GitHub Action ([`action.yml`](./action.yml)) |

---

## How to Start It

### Option 1: Docker Compose (Recommended — Full Stack in 1 Minute)

**Prerequisites:** Docker & Docker Compose.

1. **Clone the repository and create your `.env` file:**
   ```bash
   git clone https://github.com/abdulrahman149/dbt-pulse.git
   cd dbt-pulse
   cp .env.example .env
   ```
   Open `.env` and set strong values for `POSTGRES_PASSWORD` and `ADMIN_API_KEY`.

2. **Build and start PostgreSQL, the API, and the web UI:**
   ```bash
   docker compose up --build -d
   ```

3. **Create your first project** (using the `ADMIN_API_KEY` from `.env`):
   ```bash
   curl -X POST http://localhost:8000/v1/projects \
     -H "Content-Type: application/json" \
     -H "X-Admin-Key: YOUR_ADMIN_API_KEY" \
     -d '{"name": "analytics-prod"}'
   ```
   Save both keys returned in the response (**shown once**):
   - **`api_key` (`dbtp_...`)** — write/ingest key for CI pipelines and artifact uploads.
   - **`read_api_key` (`dbtp_ro_...`)** — read-only key for team members viewing the dashboard.

4. **Open the dashboard:**
   Visit **http://localhost:3000**, click **Connect**, and paste your `read_api_key` (or click **Load Sample Data** to preview offline).

---

### Option 2: Local Development (Hot Reload)

**Prerequisites:** Docker (for Postgres), Python 3.10+, Node.js 20+.

#### 1. Start PostgreSQL
```bash
# macOS / Linux
POSTGRES_PASSWORD=supersecret ADMIN_API_KEY=local-admin-key docker compose up -d db
```
```powershell
# Windows PowerShell
$env:POSTGRES_PASSWORD="supersecret"
$env:ADMIN_API_KEY="local-admin-key"
docker compose up -d db
```

#### 2. Start the FastAPI Backend
```bash
cd backend
cp .env.example .env
# Edit backend/.env to set DATABASE_URL and ADMIN_API_KEY
python -m venv .venv
source .venv/bin/activate        # Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

#### 3. Start the React Frontend
In a second terminal:
```bash
cd frontend
cp .env.example .env
npm ci
npm run dev
```
Open **http://localhost:5173**.

#### 4. (Optional) Seed Demo Data
Want to explore with 13 realistic models/sources, 37 column-lineage edges (including inherited descriptions and a partial-lineage warning), and 6 historical runs?

1. Create a project named `demo-shop` via `POST /v1/projects` (see step 3 above) and save its `read_api_key`.
2. Run the seed script from `backend/` (defaults to the most recently created `demo-shop`, or pass `--project-id <uuid>`):
   ```bash
   python seed_demo.py
   ```
3. Open **http://localhost:5173**, click **Connect**, and paste your `read_api_key`.

---

## Uploading dbt Artifacts

### Via GitHub Actions (Recommended for CI)

Use the composite GitHub Action included in [`action.yml`](./action.yml) right after `dbt build`:

```yaml
- name: Run dbt build
  run: dbt build

- name: Upload artifacts to dbt-pulse
  if: always()
  uses: abdulrahman149/dbt-pulse@v0.1.0
  with:
    api-key: ${{ secrets.DBT_PULSE_API_KEY }}
    api-url: https://your-dbt-pulse-api.example.com
    target-dir: target
```

### Via `curl`

```bash
curl -X POST https://your-dbt-pulse-api.example.com/v1/ingest \
  -H "X-API-Key: dbtp_your_ingest_key" \
  -F "manifest=@target/manifest.json" \
  -F "run_results=@target/run_results.json" \
  -F "catalog=@target/catalog.json"
```

*(Both plain `.json` and gzip-compressed `.json.gz` files are supported. Pass `?prune=false` for partial/slim CI uploads if you don't want unlisted models removed from the catalog.)*

### Via the Web UI

Click **Upload** in the top navigation bar, enter your project's **ingest key** (`dbtp_...`), and select `manifest.json`, `run_results.json`, and optional `catalog.json`.

---

## API Reference

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | None | Liveness probe |
| `GET` | `/health/ready` | None | Readiness probe (verifies PostgreSQL connectivity) |
| `POST` | `/v1/projects` | `X-Admin-Key` | Create a project and issue `api_key` + `read_api_key` |
| `PATCH` | `/v1/projects/{id}` | `X-Admin-Key` | Update project name or Slack webhook URL |
| `POST` | `/v1/projects/{id}/rotate-keys` | `X-Admin-Key` | Rotate `ingest`, `read`, or `both` API keys |
| `DELETE` | `/v1/projects/{id}` | `X-Admin-Key` | Delete a project and cascade-delete its data |
| `POST` | `/v1/ingest` | `X-API-Key` (ingest) | Upload `manifest`, `run_results`, and optional `catalog` |
| `GET` | `/v1/project` | `X-API-Key` (read/write) | Get current project metadata and key scope |
| `GET` | `/v1/projects/{id}/catalog` | `X-API-Key` (read/write) | Search & filter catalog nodes (`q`, `resource_type`, `limit`, `offset`) |
| `GET` | `/v1/projects/{id}/lineage` | `X-API-Key` (read/write) | Fetch full project lineage graph in a single request |
| `GET` | `/v1/projects/{id}/nodes/{uid}` | `X-API-Key` (read/write) | Node columns, compiled SQL, lineage, CLL summary & batched inherited descriptions, and recent runs |
| `GET` | `/v1/projects/{id}/nodes/{uid}/columns/{col}/lineage` | `X-API-Key` (read/write) | Multi-hop recursive upstream/downstream column lineage (`direction`, `max_depth`), formulas, warnings & inherited docs |
| `GET` | `/v1/projects/{id}/runs` | `X-API-Key` (read/write) | Recent dbt invocations with pass/fail/warn/skip counts |
| `GET` | `/v1/projects/{id}/runs/{run_id}` | `X-API-Key` (read/write) | Detailed per-node execution results for a run |

---

## Security Highlights

- **Scoped API keys:** Separate ingest (`dbtp_...`) and read-only (`dbtp_ro_...`) keys stored as SHA-256 / HMAC-SHA256 hashes (optional `API_KEY_PEPPER`).
- **Bounded uploads & gzip-bomb defense:** Strict chunked upload limit (`MAX_UPLOAD_BYTES`) and streaming decompression cap (`MAX_DECOMPRESSED_BYTES`).
- **SSRF & Slack injection protection:** Strict HTTPS allowlist (`hooks.slack.com`, `hooks.gov.slack.com`), public-IP DNS verification, redirect blocking, and `mrkdwn` escaping.
- **Production defaults:** Swagger `/docs` disabled unless `ENABLE_DOCS=true`, strict security headers + Nginx CSP, and bounded sliding-window rate limiting.

See [`SECURITY.md`](./SECURITY.md) for deployment hardening and vulnerability reporting.

---

## Contributing

Contributions are welcome! See [`CONTRIBUTING.md`](./CONTRIBUTING.md) for development setup and running backend/frontend checks.

## License

Licensed under the [MIT License](./LICENSE).
