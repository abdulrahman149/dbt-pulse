CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Projects & API Keys
CREATE TABLE projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    name TEXT NOT NULL,
    api_key_hash TEXT NOT NULL UNIQUE,
    read_key_hash TEXT UNIQUE,
    slack_webhook_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Individual dbt Invocations (from run_results.json)
CREATE TABLE runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid (),
    project_id UUID NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
    invocation_id TEXT NOT NULL,
    dbt_version TEXT,
    command TEXT, -- e.g. 'build', 'run', 'test'
    elapsed_time DOUBLE PRECISION,
    status TEXT NOT NULL, -- 'success', 'error', 'warn'
    generated_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (project_id, invocation_id)
);

CREATE INDEX idx_runs_project_generated ON runs (project_id, generated_at DESC);

-- 3. Per-Node Execution Metrics (from run_results.json -> results[])
CREATE TABLE run_results (
    id BIGSERIAL PRIMARY KEY,
    run_id UUID NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    unique_id TEXT NOT NULL, -- e.g. 'model.jaffle_shop.orders'
    status TEXT NOT NULL, -- 'success', 'pass', 'fail', 'error', 'skipped'
    execution_time DOUBLE PRECISION,
    message TEXT,
    rows_affected BIGINT
);

CREATE INDEX idx_run_results_run_id ON run_results (run_id);

CREATE INDEX idx_run_results_unique_id ON run_results (unique_id);

CREATE INDEX idx_run_results_unique_run ON run_results (unique_id, run_id);

-- 4. Latest Catalog Snapshot (from manifest.json + optional catalog.json)
CREATE TABLE catalog_nodes (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    unique_id TEXT NOT NULL,
    resource_type TEXT NOT NULL, -- 'model', 'source', 'seed', 'snapshot', 'test'
    name TEXT NOT NULL,
    package_name TEXT,
    database_name TEXT,
    schema_name TEXT,
    description TEXT DEFAULT '',
    compiled_code TEXT,
    columns JSONB DEFAULT '{}'::jsonb,
    parents TEXT[] DEFAULT '{}',  -- from manifest.json parent_map
    children TEXT[] DEFAULT '{}', -- from manifest.json child_map
    search_vector TSVECTOR GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(description, '')), 'B')
    ) STORED,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (project_id, unique_id)
);

CREATE INDEX idx_catalog_search ON catalog_nodes USING GIN (search_vector);

CREATE INDEX idx_catalog_project_type_name ON catalog_nodes (project_id, resource_type, name);
