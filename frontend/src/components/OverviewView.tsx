import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  GitBranch,
  Layers,
  Terminal,
  Upload,
} from "lucide-react";
import type { CatalogItem, RunNodeResult, RunSummary } from "../api";
import {
  formatDuration,
  formatNumber,
  formatRelativeTime,
  getGreeting,
  getResourceMeta,
  getStatusMeta,
  shortNodeName,
} from "../utils/format";
import { DurationSparkline, HealthRing, RunTimelineChart } from "./Charts";
import { ResourceIcon } from "./LineageGraph";

interface OverviewViewProps {
  projectName: string;
  catalog: CatalogItem[];
  runs: RunSummary[];
  latestRunResults: RunNodeResult[];
  loading: boolean;
  onNavigateTab: (tab: "overview" | "catalog" | "lineage" | "runs") => void;
  onInspectNode: (uniqueId: string) => void;
  onInspectRun: (runId: string) => void;
  onOpenIngest: () => void;
}

export function OverviewView({
  projectName,
  catalog,
  runs,
  latestRunResults,
  loading,
  onNavigateTab,
  onInspectNode,
  onInspectRun,
  onOpenIngest,
}: OverviewViewProps) {
  const latestRun = runs[0] || null;

  const resourceCounts = catalog.reduce<Record<string, number>>((acc, item) => {
    acc[item.resource_type] = (acc[item.resource_type] || 0) + 1;
    return acc;
  }, {});

  const schemaCounts = catalog.reduce<Record<string, number>>((acc, item) => {
    const key = item.schema_name || "default";
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  const topSchemas = Object.entries(schemaCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  const documentedNodes = catalog.filter(
    (c) => c.description && c.description.trim().length > 0
  ).length;
  const docCoverage =
    catalog.length > 0 ? Math.round((documentedNodes / catalog.length) * 100) : 0;

  const latestTotal = latestRun?.total_nodes || 0;
  const latestFailed = latestRun?.failed_nodes || 0;
  const latestPassed =
    latestRun?.passed_nodes ?? Math.max(0, latestTotal - latestFailed);
  const passRate = latestTotal > 0 ? Math.round((latestPassed / latestTotal) * 100) : 100;

  const validDurations = runs
    .map((r) => r.elapsed_time)
    .filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
  const avgDuration =
    validDurations.length > 0
      ? validDurations.reduce((s, v) => s + v, 0) / validDurations.length
      : null;
  const sparkValues = [...validDurations].slice(0, 12).reverse();

  const totalEdges = catalog.reduce((sum, item) => sum + (item.parent_count || 0), 0);
  const rootSources = catalog.filter((c) => (c.parent_count || 0) === 0).length;
  const terminalModels = catalog.filter((c) => (c.child_count || 0) === 0).length;

  const attentionNodes = latestRunResults.filter((r) => {
    const s = r.status.toLowerCase();
    return s === "error" || s === "fail" || s === "warn";
  });

  const slowestNodes = [...latestRunResults]
    .filter((r) => typeof r.execution_time === "number" && r.execution_time > 0)
    .sort((a, b) => (b.execution_time || 0) - (a.execution_time || 0))
    .slice(0, 4);

  // Plain-English summary written like a teammate's note
  const summaryLine = (() => {
    if (!latestRun) {
      return `Tracking ${catalog.length} catalog nodes in ${projectName}. Upload run_results.json after your next dbt build to see run health.`;
    }
    if (latestFailed > 0) {
      const firstErr = attentionNodes[0];
      const modelHint = firstErr ? ` (${shortNodeName(firstErr.unique_id)})` : "";
      return `The last dbt ${latestRun.command || "run"} finished ${formatRelativeTime(latestRun.generated_at)} with ${latestFailed} ${latestFailed === 1 ? "error" : "errors"}${modelHint}.`;
    }
    if (latestRun.status === "warn") {
      return `The last dbt ${latestRun.command || "run"} completed ${formatRelativeTime(latestRun.generated_at)} with warnings across ${latestTotal} nodes.`;
    }
    return `All ${latestTotal} nodes passed in the last dbt ${latestRun.command || "run"} (${formatRelativeTime(latestRun.generated_at)}, ${formatDuration(latestRun.elapsed_time)}).`;
  })();

  return (
    <div className="page-container">
      {/* Editorial Header */}
      <div className="overview-hero">
        <div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              marginBottom: 8,
              fontSize: 12.5,
              color: "var(--text-muted)",
            }}
          >
            <span>{getGreeting()}</span>
            <span>·</span>
            <span className="mono">{projectName}</span>
            {latestRun?.dbt_version && (
              <>
                <span>·</span>
                <span className="mono">dbt {latestRun.dbt_version}</span>
              </>
            )}
          </div>
          <h1>Project Overview</h1>
          <p>{summaryLine}</p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={() => onNavigateTab("lineage")}>
            <GitBranch size={14} color="var(--accent)" />
            Open DAG
          </button>
          <button type="button" className="btn btn-primary" onClick={onOpenIngest}>
            <Upload size={14} />
            Upload Artifacts
          </button>
        </div>
      </div>

      {/* Unified Ledger Strip */}
      <div className="ledger-grid">
        {/* Cell 1: Catalog */}
        <div className="ledger-cell" onClick={() => onNavigateTab("catalog")}>
          <div className="ledger-label">
            <span>Catalog nodes</span>
            <Database size={14} color="var(--text-muted)" />
          </div>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
            <div className="ledger-value">{loading ? "—" : formatNumber(catalog.length)}</div>
            <span className="mono" style={{ fontSize: 11.5, color: "var(--ok)" }}>
              {docCoverage}% documented
            </span>
          </div>
          <div className="progress-track">
            <div
              className="progress-fill"
              style={{ width: `${docCoverage}%`, background: "var(--ok)" }}
            />
          </div>
          <div className="ledger-sub">
            {Object.entries(resourceCounts)
              .slice(0, 4)
              .map(([type, count]) => {
                const meta = getResourceMeta(type);
                return (
                  <span key={type} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    <span className="status-dot" style={{ background: meta.color }} />
                    <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                      {count}
                    </strong>{" "}
                    {meta.plural.toLowerCase()}
                  </span>
                );
              })}
          </div>
        </div>

        {/* Cell 2: Latest Run */}
        <div
          className="ledger-cell"
          onClick={() => (latestRun ? onInspectRun(latestRun.id) : onNavigateTab("runs"))}
        >
          <div className="ledger-label">
            <span>Latest build</span>
            <Activity
              size={14}
              color={latestFailed > 0 ? "var(--err)" : "var(--text-muted)"}
            />
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div>
              <div className="ledger-value">
                {latestRun ? `${latestPassed}/${latestTotal}` : "—"}
              </div>
              <div className="ledger-sub" style={{ marginTop: 6 }}>
                {latestRun ? (
                  <>
                    <span>dbt {latestRun.command || "run"}</span>
                    <span>·</span>
                    <span
                      style={{
                        color: latestFailed > 0 ? "var(--err)" : "var(--ok)",
                        fontWeight: 500,
                      }}
                    >
                      {latestFailed > 0 ? `${latestFailed} failed` : "clean"}
                    </span>
                  </>
                ) : (
                  <span>No runs yet</span>
                )}
              </div>
            </div>
            <HealthRing percentage={latestRun ? passRate : 0} size={56} strokeWidth={5} />
          </div>
        </div>

        {/* Cell 3: Avg Duration */}
        <div className="ledger-cell" onClick={() => onNavigateTab("runs")}>
          <div className="ledger-label">
            <span>Average runtime</span>
            <Clock size={14} color="var(--text-muted)" />
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div className="ledger-value">{formatDuration(avgDuration)}</div>
              <div className="ledger-sub" style={{ marginTop: 6 }}>
                <span>
                  {runs.length} {runs.length === 1 ? "invocation" : "invocations"}
                </span>
              </div>
            </div>
            <DurationSparkline values={sparkValues} width={104} height={36} />
          </div>
        </div>

        {/* Cell 4: Lineage */}
        <div className="ledger-cell" onClick={() => onNavigateTab("lineage")}>
          <div className="ledger-label">
            <span>Dependencies</span>
            <GitBranch size={14} color="var(--text-muted)" />
          </div>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
            <div className="ledger-value">{formatNumber(totalEdges)}</div>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>edges</span>
          </div>
          <div className="ledger-sub">
            <span>
              <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                {rootSources}
              </strong>{" "}
              roots
            </span>
            <span>·</span>
            <span>
              <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                {terminalModels}
              </strong>{" "}
              marts / leaves
            </span>
          </div>
        </div>
      </div>

      {/* Main 2-Column Layout */}
      <div className="overview-grid">
        {/* Left Column */}
        <div className="stack">
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Activity size={14} color="var(--accent)" />
                Build History
              </h2>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => onNavigateTab("runs")}
              >
                All runs <ArrowRight size={13} />
              </button>
            </div>
            <div className="card-body">
              <RunTimelineChart runs={runs} onSelectRun={onInspectRun} />
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Terminal size={14} color="var(--text-secondary)" />
                Recent Runs
              </h2>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Last {Math.min(runs.length, 6)}
              </span>
            </div>
            {runs.length === 0 ? (
              <div className="empty-state">
                <Activity size={22} color="var(--text-muted)" />
                <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                  No runs recorded yet
                </div>
                <div style={{ fontSize: 12.5, maxWidth: 340 }}>
                  Send a <span className="code-chip">run_results.json</span> file from CI or use the Upload button above.
                </div>
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Command</th>
                      <th>Status</th>
                      <th>Nodes</th>
                      <th>Duration</th>
                      <th>Ran</th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.slice(0, 6).map((run) => {
                      const st = getStatusMeta(run.status);
                      return (
                        <tr
                          key={run.id}
                          onClick={() => onInspectRun(run.id)}
                          style={{ cursor: "pointer" }}
                        >
                          <td>
                            <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                              dbt {run.command || "run"}
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                              {run.invocation_id}
                            </div>
                          </td>
                          <td>
                            <span
                              className="badge"
                              style={{
                                background: st.bg,
                                borderColor: st.border,
                                color: st.color,
                              }}
                            >
                              <span className="status-dot" style={{ background: st.color }} />
                              {st.label}
                            </span>
                          </td>
                          <td className="mono" style={{ fontSize: 12.5 }}>
                            <span style={{ color: "var(--text-primary)" }}>
                              {run.passed_nodes ?? Math.max(0, run.total_nodes - run.failed_nodes)}
                            </span>
                            <span style={{ color: "var(--text-muted)" }}>/{run.total_nodes}</span>
                            {run.failed_nodes > 0 && (
                              <span style={{ color: "var(--err)", marginLeft: 6 }}>
                                ({run.failed_nodes} failed)
                              </span>
                            )}
                          </td>
                          <td className="mono" style={{ color: "var(--text-secondary)" }}>
                            {formatDuration(run.elapsed_time)}
                          </td>
                          <td style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
                            {formatRelativeTime(run.generated_at)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right Column */}
        <div className="stack">
          {/* Active Issues */}
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                {attentionNodes.length > 0 ? (
                  <AlertCircle size={14} color="var(--err)" />
                ) : (
                  <CheckCircle2 size={14} color="var(--ok)" />
                )}
                {attentionNodes.length > 0 ? "Needs a Look" : "Build Status"}
              </h2>
              {attentionNodes.length > 0 && (
                <span
                  className="badge"
                  style={{
                    background: "var(--err-soft)",
                    borderColor: "var(--err-border)",
                    color: "var(--err)",
                  }}
                >
                  {attentionNodes.length} open
                </span>
              )}
            </div>
            <div className="card-body">
              {attentionNodes.length === 0 ? (
                <div
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 10,
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--ok-soft)",
                    border: "1px solid var(--ok-border)",
                  }}
                >
                  <CheckCircle2 size={16} color="var(--ok)" style={{ marginTop: 2, flexShrink: 0 }} />
                  <div>
                    <div style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>
                      Everything passed in the last run
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--text-secondary)", marginTop: 2 }}>
                      No errors or test warnings to follow up on right now.
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {attentionNodes.map((res) => {
                    const st = getStatusMeta(res.status);
                    return (
                      <div
                        key={res.unique_id}
                        onClick={() => onInspectNode(res.unique_id)}
                        style={{
                          padding: "12px 14px",
                          borderRadius: 8,
                          background: "var(--err-soft)",
                          border: `1px solid ${st.border}`,
                          cursor: "pointer",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <strong style={{ color: "var(--text-primary)", fontSize: 13 }}>
                            {shortNodeName(res.unique_id)}
                          </strong>
                          <span className="mono" style={{ fontSize: 11.5, color: st.color }}>
                            {st.label} · {formatDuration(res.execution_time)}
                          </span>
                        </div>
                        {res.message && (
                          <div
                            className="mono"
                            style={{
                              marginTop: 7,
                              fontSize: 11.5,
                              color: "var(--text-secondary)",
                              lineHeight: 1.5,
                              display: "-webkit-box",
                              WebkitLineClamp: 2,
                              WebkitBoxOrient: "vertical",
                              overflow: "hidden",
                            }}
                          >
                            {res.message}
                          </div>
                        )}
                        <div
                          style={{
                            marginTop: 8,
                            fontSize: 12,
                            color: "var(--accent)",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontWeight: 500,
                          }}
                        >
                          Open model &amp; SQL <ArrowRight size={12} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Slowest Models */}
          {slowestNodes.length > 0 && (
            <div className="card">
              <div className="card-header">
                <h2 className="card-title">
                  <Clock size={14} color="var(--warn)" />
                  Slowest in Latest Run
                </h2>
              </div>
              <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 11 }}>
                {slowestNodes.map((n) => {
                  const maxExec = slowestNodes[0].execution_time || 1;
                  const pct = Math.max(8, Math.round(((n.execution_time || 0) / maxExec) * 100));
                  const st = getStatusMeta(n.status);
                  return (
                    <div
                      key={n.unique_id}
                      onClick={() => onInspectNode(n.unique_id)}
                      style={{ cursor: "pointer" }}
                    >
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          marginBottom: 5,
                          fontSize: 12.5,
                        }}
                      >
                        <span style={{ fontWeight: 500, color: "var(--text-primary)" }}>
                          {shortNodeName(n.unique_id)}
                        </span>
                        <span className="mono" style={{ color: st.color, fontSize: 12 }}>
                          {formatDuration(n.execution_time)}
                        </span>
                      </div>
                      <div className="progress-track">
                        <div
                          className="progress-fill"
                          style={{
                            width: `${pct}%`,
                            background: st.isFailure ? "var(--err)" : "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Schemas & Quick Jump */}
          <div className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Layers size={14} color="var(--text-secondary)" />
                Schemas
              </h2>
              <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {topSchemas.length} {topSchemas.length === 1 ? "schema" : "schemas"}
              </span>
            </div>
            <div className="card-body">
              {topSchemas.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  No catalog nodes loaded.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {topSchemas.map(([schema, count]) => {
                    const pct = Math.round((count / Math.max(catalog.length, 1)) * 100);
                    return (
                      <div key={schema}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            fontSize: 12.5,
                            marginBottom: 4,
                          }}
                        >
                          <span className="mono" style={{ color: "var(--text-primary)" }}>
                            {schema}
                          </span>
                          <span className="mono" style={{ color: "var(--text-muted)", fontSize: 12 }}>
                            {count} ({pct}%)
                          </span>
                        </div>
                        <div className="progress-track">
                          <div
                            className="progress-fill"
                            style={{ width: `${pct}%`, background: "var(--info)" }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {catalog.length > 0 && (
                <div
                  style={{
                    marginTop: 18,
                    paddingTop: 14,
                    borderTop: "1px solid var(--border-subtle)",
                  }}
                >
                  <div className="section-eyebrow" style={{ marginBottom: 9 }}>
                    Jump to model
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {catalog.slice(0, 8).map((item) => (
                      <button
                        key={item.unique_id}
                        type="button"
                        className="chip"
                        onClick={() => onInspectNode(item.unique_id)}
                      >
                        <ResourceIcon type={item.resource_type} size={11} />
                        {item.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
