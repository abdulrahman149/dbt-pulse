import { useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  ArrowUpDown,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Search,
  Terminal,
  X,
} from "lucide-react";
import type { RunNodeResult, RunSummary } from "../api";
import {
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTimestamp,
  getStatusMeta,
  inferResourceTypeFromId,
  shortNodeName,
} from "../utils/format";
import { ExecutionBar, HealthRing } from "./Charts";
import { ResourceIcon } from "./LineageGraph";

interface RunsViewProps {
  runs: RunSummary[];
  selectedRunId: string | null;
  onSelectRunId: (id: string) => void;
  runResults: RunNodeResult[];
  loadingDetail: boolean;
  hasBanner: boolean;
  onInspectNode: (uniqueId: string) => void;
}

export function RunsView({
  runs,
  selectedRunId,
  onSelectRunId,
  runResults,
  loadingDetail,
  hasBanner,
  onInspectNode,
}: RunsViewProps) {
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [resultFilter, setResultFilter] = useState<"all" | "failed" | "passed">("all");
  const [resultSearch, setResultSearch] = useState("");
  const [sortBy, setSortBy] = useState<"status" | "duration">("status");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filteredRuns = useMemo(() => {
    if (!statusFilter) return runs;
    return runs.filter((r) => r.status.toLowerCase() === statusFilter);
  }, [runs, statusFilter]);

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) || filteredRuns[0] || null,
    [runs, filteredRuns, selectedRunId]
  );

  const filteredResults = useMemo(() => {
    let list = [...runResults];
    if (resultFilter === "failed") {
      list = list.filter((r) => getStatusMeta(r.status).isFailure);
    } else if (resultFilter === "passed") {
      list = list.filter((r) => getStatusMeta(r.status).isSuccess);
    }
    if (resultSearch.trim()) {
      const q = resultSearch.toLowerCase();
      list = list.filter(
        (r) =>
          r.unique_id.toLowerCase().includes(q) ||
          (r.message || "").toLowerCase().includes(q)
      );
    }
    if (sortBy === "duration") {
      list.sort((a, b) => (b.execution_time || 0) - (a.execution_time || 0));
    } else {
      list.sort((a, b) => {
        const af = getStatusMeta(a.status).isFailure ? 0 : 1;
        const bf = getStatusMeta(b.status).isFailure ? 0 : 1;
        if (af !== bf) return af - bf;
        return (b.execution_time || 0) - (a.execution_time || 0);
      });
    }
    return list;
  }, [runResults, resultFilter, resultSearch, sortBy]);

  const failedResults = useMemo(
    () => runResults.filter((r) => getStatusMeta(r.status).isFailure),
    [runResults]
  );

  const maxExec = Math.max(...runResults.map((r) => r.execution_time || 0.05), 0.05);

  const copyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className={`split-layout ${hasBanner ? "split-layout--with-banner" : ""}`}>
      {/* Left Runs List */}
      <aside className="sidebar">
        <div className="sidebar-top">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <strong style={{ fontSize: 13.5 }}>Runs</strong>
            <span className="nav-count">{filteredRuns.length}</span>
          </div>
          <div className="chip-row">
            {[
              { id: "", label: "All" },
              { id: "success", label: "Passed" },
              { id: "error", label: "Failed" },
              { id: "warn", label: "Warn" },
            ].map((opt) => (
              <button
                key={opt.id || "all"}
                type="button"
                className={`chip ${statusFilter === opt.id ? "active" : ""}`}
                onClick={() => setStatusFilter(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="sidebar-list">
          {filteredRuns.length === 0 ? (
            <div className="empty-state" style={{ padding: "36px 14px" }}>
              <Activity size={20} color="var(--text-muted)" />
              <div style={{ fontSize: 13, fontWeight: 600 }}>No runs match</div>
            </div>
          ) : (
            filteredRuns.map((run) => {
              const st = getStatusMeta(run.status);
              const isSelected = selectedRun?.id === run.id;
              const passedCount =
                run.passed_nodes ?? Math.max(0, run.total_nodes - run.failed_nodes);
              const passRatio =
                run.total_nodes > 0
                  ? Math.round((passedCount / run.total_nodes) * 100)
                  : 100;

              return (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => onSelectRunId(run.id)}
                  className={`list-item ${isSelected ? "active" : ""}`}
                  style={{ gap: 6 }}
                >
                  <div className="list-item-row">
                    <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      {st.isFailure ? (
                        <AlertCircle size={14} color={st.color} />
                      ) : (
                        <CheckCircle2 size={14} color={st.color} />
                      )}
                      <span className="list-item-name">dbt {run.command || "run"}</span>
                    </div>
                    <span className="mono" style={{ fontSize: 11.5, color: "var(--text-secondary)" }}>
                      {formatDuration(run.elapsed_time)}
                    </span>
                  </div>

                  <div className="progress-track" style={{ height: 4 }}>
                    <div
                      className="progress-fill"
                      style={{ width: `${passRatio}%`, background: "var(--ok)" }}
                    />
                    {run.failed_nodes > 0 && (
                      <div
                        className="progress-fill"
                        style={{ width: `${100 - passRatio}%`, background: "var(--err)" }}
                      />
                    )}
                  </div>

                  <div className="list-item-meta">
                    <span className="mono" style={{ fontSize: 10.5 }}>
                      {run.invocation_id.slice(0, 18)}
                    </span>
                    <span>{formatRelativeTime(run.generated_at)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Run Inspector */}
      <main className="main-pane">
        {selectedRun ? (
          <div style={{ maxWidth: 1040, animation: "fade-in 0.16s ease" }} className="stack">
            {/* Run Header */}
            <div className="card" style={{ padding: "20px 22px" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 20,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <Terminal size={17} color="var(--accent)" />
                    <h1 className="display-title" style={{ fontSize: 26 }}>
                      dbt {selectedRun.command || "run"}
                    </h1>
                    {(() => {
                      const st = getStatusMeta(selectedRun.status);
                      return (
                        <span
                          className="badge"
                          style={{ background: st.bg, borderColor: st.border, color: st.color }}
                        >
                          <span className="status-dot" style={{ background: st.color }} />
                          {st.label}
                        </span>
                      );
                    })()}
                    {selectedRun.dbt_version && (
                      <span className="code-chip">v{selectedRun.dbt_version}</span>
                    )}
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      marginTop: 10,
                      fontSize: 12.5,
                      color: "var(--text-secondary)",
                      flexWrap: "wrap",
                    }}
                  >
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ padding: "2px 6px" }}
                      onClick={() => copyValue("inv", selectedRun.invocation_id)}
                    >
                      {copiedId === "inv" ? (
                        <Check size={12} color="var(--ok)" />
                      ) : (
                        <Copy size={12} />
                      )}
                      <span className="mono">{selectedRun.invocation_id}</span>
                    </button>
                    <span>·</span>
                    <span>{formatTimestamp(selectedRun.generated_at)}</span>
                    <span>·</span>
                    <span className="mono" style={{ color: "var(--text-primary)" }}>
                      <Clock size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                      {formatDuration(selectedRun.elapsed_time)}
                    </span>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <div style={{ textAlign: "right" }}>
                    <div className="section-eyebrow">Pass rate</div>
                    <div className="mono" style={{ fontSize: 14.5, fontWeight: 600, marginTop: 2 }}>
                      <span style={{ color: "var(--ok)" }}>
                        {selectedRun.passed_nodes ??
                          Math.max(0, selectedRun.total_nodes - selectedRun.failed_nodes)}
                      </span>
                      <span style={{ color: "var(--text-muted)" }}> / {selectedRun.total_nodes}</span>
                    </div>
                  </div>
                  <HealthRing
                    percentage={
                      selectedRun.total_nodes > 0
                        ? ((selectedRun.passed_nodes ??
                            Math.max(0, selectedRun.total_nodes - selectedRun.failed_nodes)) /
                            selectedRun.total_nodes) *
                          100
                        : 100
                    }
                    size={58}
                    strokeWidth={5}
                  />
                </div>
              </div>
            </div>

            {/* Failures */}
            {failedResults.length > 0 && (
              <div
                className="card"
                style={{
                  borderColor: "var(--err-border)",
                  background: "var(--err-soft)",
                }}
              >
                <div className="card-header" style={{ borderBottomColor: "var(--err-border)" }}>
                  <h2 className="card-title" style={{ color: "var(--err)" }}>
                    <AlertCircle size={14} color="var(--err)" />
                    Failures ({failedResults.length})
                  </h2>
                </div>
                <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {failedResults.map((err) => (
                    <div
                      key={err.unique_id}
                      style={{
                        padding: 14,
                        borderRadius: 8,
                        background: "var(--bg-surface)",
                        border: "1px solid var(--err-border)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 10,
                          flexWrap: "wrap",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <ResourceIcon type={inferResourceTypeFromId(err.unique_id)} size={14} />
                          <strong style={{ color: "var(--text-primary)" }}>
                            {shortNodeName(err.unique_id)}
                          </strong>
                          <span className="mono" style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {err.unique_id}
                          </span>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                          {err.message && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => copyValue(err.unique_id, err.message || "")}
                            >
                              {copiedId === err.unique_id ? (
                                <Check size={12} color="var(--ok)" />
                              ) : (
                                <Copy size={12} />
                              )}
                              {copiedId === err.unique_id ? "Copied" : "Copy error"}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() => onInspectNode(err.unique_id)}
                          >
                            Open model <ArrowRight size={12} />
                          </button>
                        </div>
                      </div>
                      {err.message && (
                        <pre
                          className="mono"
                          style={{
                            margin: "10px 0 0",
                            padding: "10px 12px",
                            borderRadius: 6,
                            background: "var(--bg-code)",
                            border: "1px solid var(--border-subtle)",
                            color: "var(--err)",
                            fontSize: 12,
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}
                        >
                          {err.message}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Node Timing Table */}
            <div className="card">
              <div className="card-header" style={{ flexWrap: "wrap" }}>
                <h2 className="card-title">
                  <Activity size={14} color="var(--accent)" />
                  Node Timings
                  <span className="nav-count">{filteredResults.length}</span>
                </h2>

                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div className="chip-row">
                    {(["all", "failed", "passed"] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`chip ${resultFilter === f ? "active" : ""}`}
                        onClick={() => setResultFilter(f)}
                      >
                        {f === "all" ? "All" : f === "failed" ? "Failed" : "Passed"}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setSortBy((s) => (s === "status" ? "duration" : "status"))}
                  >
                    <ArrowUpDown size={12} />
                    {sortBy === "status" ? "Errors first" : "Slowest first"}
                  </button>

                  <div className="input-wrap" style={{ width: 185 }}>
                    <Search size={13} className="input-icon" />
                    <input
                      className="input"
                      style={{ paddingTop: 4, paddingBottom: 4, fontSize: 12 }}
                      value={resultSearch}
                      onChange={(e) => setResultSearch(e.target.value)}
                      placeholder="Filter nodes..."
                    />
                    {resultSearch && (
                      <button
                        type="button"
                        className="input-clear"
                        onClick={() => setResultSearch("")}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {loadingDetail ? (
                <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="skeleton" style={{ height: 40 }} />
                  <div className="skeleton" style={{ height: 40 }} />
                  <div className="skeleton" style={{ height: 40 }} />
                </div>
              ) : filteredResults.length === 0 ? (
                <div className="empty-state" style={{ padding: "30px 16px" }}>
                  <span style={{ fontSize: 13 }}>No node results match this filter.</span>
                </div>
              ) : (
                <div style={{ overflowX: "auto" }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Node</th>
                        <th>Status</th>
                        <th style={{ width: "28%" }}>Duration</th>
                        <th>Rows</th>
                        <th style={{ textAlign: "right" }}>Model</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredResults.map((r) => {
                        const st = getStatusMeta(r.status);
                        const rType = inferResourceTypeFromId(r.unique_id);
                        return (
                          <tr
                            key={r.unique_id}
                            onClick={() => onInspectNode(r.unique_id)}
                            style={{ cursor: "pointer" }}
                          >
                            <td>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <ResourceIcon type={rType} size={13} />
                                <div>
                                  <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                                    {shortNodeName(r.unique_id)}
                                  </div>
                                  <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
                                    {r.unique_id}
                                  </div>
                                </div>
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
                            <td>
                              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <span
                                  className="mono"
                                  style={{ width: 52, fontSize: 12, color: "var(--text-primary)" }}
                                >
                                  {formatDuration(r.execution_time)}
                                </span>
                                <div style={{ flex: 1 }}>
                                  <ExecutionBar
                                    value={r.execution_time || 0}
                                    max={maxExec}
                                    color={st.color}
                                  />
                                </div>
                              </div>
                            </td>
                            <td className="mono" style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>
                              {formatNumber(r.rows_affected)}
                            </td>
                            <td style={{ textAlign: "right" }}>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: "var(--accent)",
                                  fontWeight: 500,
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                }}
                              >
                                Open <ArrowRight size={12} />
                              </span>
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
        ) : (
          <div className="empty-state" style={{ minHeight: "60vh" }}>
            <Activity size={28} color="var(--text-muted)" />
            <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)" }}>
              No runs yet
            </div>
            <div style={{ fontSize: 13 }}>
              Upload a <span className="code-chip">run_results.json</span> file after running dbt to see timings here.
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
