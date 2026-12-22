import { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpLeft,
  Check,
  Clock,
  Code2,
  Columns3,
  Copy,
  Database,
  FileCode2,
  GitBranch,
  GitFork,
  Rows3,
  Search,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import type {
  CatalogItem,
  ColumnLineageModelStatus,
  ColumnLineageResponse,
  ColumnLineageSummaryItem,
  NodeColumnMeta,
  NodeDetail,
  NodeRunHistoryItem,
} from "../api";
import {
  buildSafeDbtSelectCommand,
  buildSchemaYmlSnippet,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTimestamp,
  getLineageStatusMeta,
  getResourceMeta,
  getStatusMeta,
  getTransformationMeta,
  shortNodeName,
} from "../utils/format";
import { ExecutionBar } from "./Charts";
import { ColumnLineagePanel } from "./ColumnLineagePanel";
import { LineageGraph, ResourceIcon } from "./LineageGraph";
import { SqlViewer } from "./SqlViewer";

interface CatalogViewProps {
  items: CatalogItem[];
  allItems: CatalogItem[];
  query: string;
  onQueryChange: (q: string) => void;
  typeFilter: string;
  onTypeFilterChange: (t: string) => void;
  selectedId: string | null;
  onSelectId: (id: string) => void;
  nodeDetail: NodeDetail | null;
  nodeRecentRuns: NodeRunHistoryItem[];
  columnLineageStatus: ColumnLineageModelStatus | null;
  columnLineageSummary: Record<string, ColumnLineageSummaryItem>;
  selectedColumn: string | null;
  onSelectColumn: (col: string | null) => void;
  onSelectColumnTarget: (nodeId: string, col: string) => void;
  columnLineageData: ColumnLineageResponse | null;
  loadingColumnLineage: boolean;
  columnLineageError: string | null;
  buildDeepLinkUrl: (nodeId: string, col: string) => string;
  loadingDetail: boolean;
  latestStatusByNode: Record<string, string>;
  hasBanner: boolean;
  onJumpToRun: (runId: string) => void;
}

type InspectorTab = "all" | "lineage" | "columns" | "sql" | "runs";

export function CatalogView({
  items,
  allItems,
  query,
  onQueryChange,
  typeFilter,
  onTypeFilterChange,
  selectedId,
  onSelectId,
  nodeDetail,
  nodeRecentRuns,
  columnLineageStatus,
  columnLineageSummary,
  selectedColumn,
  onSelectColumn,
  onSelectColumnTarget,
  columnLineageData,
  loadingColumnLineage,
  columnLineageError,
  buildDeepLinkUrl,
  loadingDetail,
  latestStatusByNode,
  hasBanner,
  onJumpToRun,
}: CatalogViewProps) {
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("all");
  const [columnSearch, setColumnSearch] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const nodeLookup = useMemo(() => {
    const map: Record<string, { resource_type: string; schema_name: string | null }> = {};
    for (const item of allItems) {
      map[item.unique_id] = {
        resource_type: item.resource_type,
        schema_name: item.schema_name,
      };
    }
    return map;
  }, [allItems]);

  const typeCounts = useMemo(() => {
    const counts: Record<string, number> = { "": allItems.length };
    for (const item of allItems) {
      counts[item.resource_type] = (counts[item.resource_type] || 0) + 1;
    }
    return counts;
  }, [allItems]);

  const availableTypes = useMemo(() => {
    const base = ["", "model", "source"];
    const extra = Object.keys(typeCounts).filter(
      (k) => k && !base.includes(k) && typeCounts[k] > 0
    );
    return [...base, ...extra];
  }, [typeCounts]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore
    }
  };

  const mergedColumns = useMemo(() => {
    const map: Record<string, NodeColumnMeta> = {};
    const lowerSeen = new Set<string>();
    if (nodeDetail?.columns) {
      for (const [k, v] of Object.entries(nodeDetail.columns)) {
        map[k] = v;
        lowerSeen.add(k.toLowerCase());
      }
    }
    for (const colName of Object.keys(columnLineageSummary || {})) {
      if (!lowerSeen.has(colName.toLowerCase())) {
        map[colName] = { name: colName };
        lowerSeen.add(colName.toLowerCase());
      }
    }
    return map;
  }, [nodeDetail, columnLineageSummary]);

  const summaryByLower = useMemo(() => {
    const out: Record<string, ColumnLineageSummaryItem> = {};
    for (const [k, v] of Object.entries(columnLineageSummary || {})) {
      out[k.toLowerCase()] = v;
    }
    return out;
  }, [columnLineageSummary]);

  const columnsEntries = useMemo(() => {
    const entries = Object.entries(mergedColumns);
    if (!columnSearch.trim()) return entries;
    const needle = columnSearch.toLowerCase();
    return entries.filter(([colName, meta]) => {
      const cll = summaryByLower[colName.toLowerCase()];
      return (
        colName.toLowerCase().includes(needle) ||
        (meta.type || "").toLowerCase().includes(needle) ||
        (meta.description || "").toLowerCase().includes(needle) ||
        (cll?.inherited_description || "").toLowerCase().includes(needle) ||
        (cll?.transformation_type || "").toLowerCase().includes(needle)
      );
    });
  }, [mergedColumns, summaryByLower, columnSearch]);

  const totalCols = Object.keys(mergedColumns).length;
  const documentedCols = Object.values(mergedColumns).filter((c) => c.description?.trim()).length;
  const colDocPct = totalCols > 0 ? Math.round((documentedCols / totalCols) * 100) : 0;

  const hasPartialCllWarning = Boolean(
    columnLineageStatus &&
      columnLineageStatus.status !== "complete" &&
      columnLineageStatus.warning_message
  );
  const cllStatusMeta = columnLineageStatus
    ? getLineageStatusMeta(columnLineageStatus.status)
    : null;

  const latestNodeRun = nodeRecentRuns[0] || null;
  const maxNodeRunTime = Math.max(...nodeRecentRuns.map((r) => r.execution_time || 0.1), 0.1);

  return (
    <div className={`split-layout ${hasBanner ? "split-layout--with-banner" : ""}`}>
      {/* Left Sidebar */}
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="input-wrap">
            <Search size={14} className="input-icon" />
            <input
              className="input"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search models, sources, docs..."
            />
            {query && (
              <button
                type="button"
                className="input-clear"
                onClick={() => onQueryChange("")}
                aria-label="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="chip-row">
            {availableTypes.map((t) => {
              const label = t ? getResourceMeta(t).label : "All";
              const count = typeCounts[t] ?? 0;
              return (
                <button
                  key={t || "all"}
                  type="button"
                  onClick={() => onTypeFilterChange(t)}
                  className={`chip ${typeFilter === t ? "active" : ""}`}
                >
                  {label}
                  <span className="chip-count">{count}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="sidebar-list">
          {items.length === 0 ? (
            <div className="empty-state" style={{ padding: "36px 14px" }}>
              <Database size={20} color="var(--text-muted)" />
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)" }}>
                Nothing matches
              </div>
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                Try clearing a filter or broadening your search.
              </div>
            </div>
          ) : (
            items.map((item) => {
              const resMeta = getResourceMeta(item.resource_type);
              const latestStatus = latestStatusByNode[item.unique_id];
              const statusMeta = latestStatus ? getStatusMeta(latestStatus) : null;
              const isSelected = selectedId === item.unique_id;

              return (
                <button
                  key={item.unique_id}
                  type="button"
                  onClick={() => onSelectId(item.unique_id)}
                  className={`list-item ${isSelected ? "active" : ""}`}
                >
                  <div className="list-item-row">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <ResourceIcon type={item.resource_type} size={13} />
                      <span className="list-item-name">{item.name}</span>
                    </div>
                    {statusMeta && (
                      <span
                        title={`Latest run: ${statusMeta.label}`}
                        className="status-dot"
                        style={{ background: statusMeta.color }}
                      />
                    )}
                  </div>

                  <div className="list-item-meta">
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span style={{ fontSize: 11, fontWeight: 500, color: resMeta.color }}>
                        {resMeta.label}
                      </span>
                      <span>·</span>
                      <span
                        className="mono"
                        style={{
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {item.schema_name || "default"}
                      </span>
                    </div>
                    <div
                      className="mono"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        flexShrink: 0,
                        fontSize: 10.5,
                      }}
                    >
                      <span>↑{item.parent_count || 0}</span>
                      <span>↓{item.child_count || 0}</span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Node Inspector */}
      <main className="main-pane">
        {loadingDetail && !nodeDetail ? (
          <div style={{ maxWidth: 1020, display: "flex", flexDirection: "column", gap: 16 }}>
            <div className="skeleton" style={{ height: 132 }} />
            <div className="skeleton" style={{ height: 285 }} />
            <div className="skeleton" style={{ height: 170 }} />
          </div>
        ) : nodeDetail ? (
          <div style={{ maxWidth: 1040, animation: "fade-in 0.16s ease" }}>
            {/* Header Card */}
            <div className="card" style={{ padding: "20px 22px" }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 16,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    className="mono"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 11.5,
                      color: "var(--text-muted)",
                      marginBottom: 8,
                      flexWrap: "wrap",
                    }}
                  >
                    {nodeDetail.package_name && (
                      <>
                        <span>{nodeDetail.package_name}</span>
                        <span>/</span>
                      </>
                    )}
                    <span>{nodeDetail.database_name || "warehouse"}</span>
                    <span>.</span>
                    <span style={{ color: "var(--text-secondary)" }}>
                      {nodeDetail.schema_name || "default"}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <h1 className="display-title" style={{ fontSize: 28 }}>
                      {nodeDetail.name}
                    </h1>
                    {(() => {
                      const rm = getResourceMeta(nodeDetail.resource_type);
                      return (
                        <span
                          className="badge"
                          style={{ background: rm.bg, borderColor: rm.border, color: rm.color }}
                        >
                          <ResourceIcon type={nodeDetail.resource_type} size={11} />
                          {rm.label}
                        </span>
                      );
                    })()}
                    {latestNodeRun &&
                      (() => {
                        const st = getStatusMeta(latestNodeRun.status);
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
                    {hasPartialCllWarning && cllStatusMeta && (
                      <span
                        className="badge"
                        title={columnLineageStatus?.warning_message || undefined}
                        style={{
                          background: cllStatusMeta.bg,
                          borderColor: cllStatusMeta.border,
                          color: cllStatusMeta.color,
                        }}
                      >
                        <AlertTriangle size={11} />
                        {cllStatusMeta.label}
                      </span>
                    )}
                  </div>

                  <p
                    style={{
                      margin: "10px 0 0",
                      color: nodeDetail.description
                        ? "var(--text-secondary)"
                        : "var(--text-muted)",
                      fontSize: 13.5,
                      lineHeight: 1.6,
                      maxWidth: 720,
                    }}
                  >
                    {nodeDetail.description || "No description documented in manifest.json yet."}
                  </p>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => copyText("id", nodeDetail.unique_id)}
                    title={nodeDetail.unique_id}
                  >
                    {copiedKey === "id" ? <Check size={13} color="var(--ok)" /> : <Copy size={13} />}
                    {copiedKey === "id" ? "Copied" : "unique_id"}
                  </button>
                  {nodeDetail.resource_type !== "source" && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => copyText("cli", buildSafeDbtSelectCommand(nodeDetail.name))}
                    >
                      {copiedKey === "cli" ? (
                        <Check size={13} color="var(--ok)" />
                      ) : (
                        <Terminal size={13} color="var(--accent)" />
                      )}
                      {copiedKey === "cli" ? "Copied" : "Copy dbt select"}
                    </button>
                  )}
                </div>
              </div>

              {/* Compact Stats */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                  gap: 12,
                  marginTop: 18,
                  paddingTop: 15,
                  borderTop: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <ArrowUpLeft size={14} color="var(--text-muted)" />
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Upstream</div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {nodeDetail.parents.length}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <ArrowDownRight size={14} color="var(--accent)" />
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Downstream</div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {nodeDetail.children.length}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <Columns3 size={14} color="var(--ok)" />
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Columns</div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {totalCols}{" "}
                      {totalCols > 0 && (
                        <span style={{ fontSize: 11, color: "var(--text-muted)", fontWeight: 400 }}>
                          ({colDocPct}% doc)
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <Clock size={14} color="var(--warn)" />
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Last runtime</div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {latestNodeRun ? formatDuration(latestNodeRun.execution_time) : "—"}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                  <Rows3 size={14} color="var(--info)" />
                  <div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>Rows affected</div>
                    <div className="mono" style={{ fontWeight: 600, fontSize: 13.5 }}>
                      {latestNodeRun ? formatNumber(latestNodeRun.rows_affected) : "—"}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Sub-Tabs */}
            <div className="subtabs">
              <button
                type="button"
                className={`subtab ${inspectorTab === "all" ? "active" : ""}`}
                onClick={() => setInspectorTab("all")}
              >
                Overview
              </button>
              <button
                type="button"
                className={`subtab ${inspectorTab === "lineage" ? "active" : ""}`}
                onClick={() => setInspectorTab("lineage")}
              >
                <GitBranch size={13} />
                Lineage
              </button>
              <button
                type="button"
                className={`subtab ${inspectorTab === "columns" ? "active" : ""}`}
                onClick={() => setInspectorTab("columns")}
              >
                <Columns3 size={13} />
                Columns ({totalCols})
              </button>
              {nodeDetail.compiled_code && (
                <button
                  type="button"
                  className={`subtab ${inspectorTab === "sql" ? "active" : ""}`}
                  onClick={() => setInspectorTab("sql")}
                >
                  <Code2 size={13} />
                  SQL
                </button>
              )}
              <button
                type="button"
                className={`subtab ${inspectorTab === "runs" ? "active" : ""}`}
                onClick={() => setInspectorTab("runs")}
              >
                <Activity size={13} />
                History ({nodeRecentRuns.length})
              </button>
            </div>

            <div className="stack">
              {(inspectorTab === "all" || inspectorTab === "lineage") && (
                <section>
                  <LineageGraph
                    currentId={nodeDetail.unique_id}
                    currentName={nodeDetail.name}
                    currentResourceType={nodeDetail.resource_type}
                    currentSchema={nodeDetail.schema_name}
                    parents={nodeDetail.parents}
                    childrenIds={nodeDetail.children}
                    nodeLookup={nodeLookup}
                    statusLookup={latestStatusByNode}
                    onSelectNode={onSelectId}
                    columnCount={totalCols}
                    onInspectColumns={() => {
                      setInspectorTab("columns");
                      const firstCol = Object.keys(mergedColumns)[0];
                      if (firstCol && !selectedColumn) {
                        onSelectColumn(firstCol);
                      }
                    }}
                  />
                </section>
              )}

              {selectedColumn && (inspectorTab === "all" || inspectorTab === "columns") && (
                <ColumnLineagePanel
                  data={columnLineageData}
                  loading={loadingColumnLineage}
                  error={columnLineageError}
                  selectedColumn={selectedColumn}
                  onSelectColumnTarget={onSelectColumnTarget}
                  onClose={() => onSelectColumn(null)}
                  buildDeepLinkUrl={buildDeepLinkUrl}
                />
              )}

              {(inspectorTab === "all" || inspectorTab === "columns") && (
                <section className="card">
                  <div className="card-header" style={{ flexWrap: "wrap" }}>
                    <h3 className="card-title">
                      <Columns3 size={14} color="var(--ok)" />
                      Columns
                      <span className="nav-count">{totalCols}</span>
                      {totalCols > 0 && (
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 400,
                            color: "var(--text-muted)",
                            marginLeft: 4,
                          }}
                        >
                          · Click any column for lineage
                        </span>
                      )}
                    </h3>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      {totalCols > 0 && (
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            fontSize: 12,
                            color: "var(--text-muted)",
                          }}
                        >
                          <span>
                            {documentedCols}/{totalCols} documented
                          </span>
                          <div className="progress-track" style={{ width: 68 }}>
                            <div
                              className="progress-fill"
                              style={{ width: `${colDocPct}%`, background: "var(--ok)" }}
                            />
                          </div>
                        </div>
                      )}
                      {totalCols > 3 && (
                        <div className="input-wrap" style={{ width: 190 }}>
                          <Search size={13} className="input-icon" />
                          <input
                            className="input"
                            style={{ paddingTop: 4, paddingBottom: 4, fontSize: 12 }}
                            value={columnSearch}
                            onChange={(e) => setColumnSearch(e.target.value)}
                            placeholder="Filter columns..."
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {hasPartialCllWarning && columnLineageStatus && (
                    <div className="cll-warning-banner">
                      <AlertTriangle
                        size={14}
                        color="var(--warn)"
                        style={{ flexShrink: 0, marginTop: 1 }}
                      />
                      <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                          <strong style={{ fontSize: 12, color: "var(--text-primary)" }}>
                            {cllStatusMeta?.label || "Partial Lineage"}
                          </strong>
                          {columnLineageStatus.warning_code && (
                            <span className="code-chip" style={{ fontSize: 10.5 }}>
                              {columnLineageStatus.warning_code}
                            </span>
                          )}
                          {columnLineageStatus.dialect && (
                            <span className="code-chip" style={{ fontSize: 10.5 }}>
                              {columnLineageStatus.dialect}
                            </span>
                          )}
                        </div>
                        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                          {columnLineageStatus.warning_message}
                        </span>
                      </div>
                    </div>
                  )}

                  {columnsEntries.length === 0 ? (
                    <div className="empty-state" style={{ padding: "26px 16px" }}>
                      <Columns3 size={18} color="var(--text-muted)" />
                      <div style={{ fontSize: 13 }}>
                        {totalCols === 0
                          ? hasPartialCllWarning
                            ? "No columns extracted — see the column-lineage warning above."
                            : "No column metadata yet. Include catalog.json when uploading artifacts to populate types."
                          : "No columns match that filter."}
                      </div>
                    </div>
                  ) : (
                    <div style={{ overflowX: "auto" }}>
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th style={{ width: "22%" }}>Column</th>
                            <th style={{ width: "14%" }}>Type</th>
                            <th style={{ width: "20%" }}>Lineage</th>
                            <th>Description</th>
                          </tr>
                        </thead>
                        <tbody>
                          {columnsEntries.map(([colName, meta]) => {
                            const cll = summaryByLower[colName.toLowerCase()];
                            const tm = cll
                              ? getTransformationMeta(cll.transformation_type)
                              : null;
                            const isColSelected =
                              selectedColumn?.toLowerCase() === colName.toLowerCase();
                            const ownDesc = meta.description?.trim() || "";
                            const yamlKey = `yml-${colName}`;

                            return (
                              <tr
                                key={colName}
                                className={`col-row-clickable ${isColSelected ? "col-row-active" : ""}`}
                                onClick={() =>
                                  onSelectColumn(isColSelected ? null : colName)
                                }
                              >
                                <td
                                  className="mono"
                                  style={{ color: "var(--text-primary)", fontWeight: 500 }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <GitFork
                                      size={12}
                                      color={
                                        isColSelected ? "var(--accent)" : "var(--text-muted)"
                                      }
                                      style={{ flexShrink: 0 }}
                                    />
                                    <span>{colName}</span>
                                    {cll?.warning && (
                                      <span
                                        title={cll.warning.message}
                                        style={{ display: "inline-flex", color: "var(--warn)" }}
                                      >
                                        <AlertTriangle size={12} />
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  {meta.type ? (
                                    <span className="code-chip">{meta.type}</span>
                                  ) : (
                                    <span style={{ color: "var(--text-muted)" }}>—</span>
                                  )}
                                </td>
                                <td>
                                  {tm && cll ? (
                                    <div
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 6,
                                        flexWrap: "wrap",
                                      }}
                                    >
                                      <span
                                        className="badge"
                                        style={{
                                          background: tm.bg,
                                          borderColor: tm.border,
                                          color: tm.color,
                                          fontSize: 10.5,
                                          padding: "1px 6px",
                                        }}
                                      >
                                        {tm.label}
                                      </span>
                                      <span
                                        className="mono"
                                        style={{ fontSize: 10.5, color: "var(--text-muted)" }}
                                        title="1-hop upstream / downstream column count"
                                      >
                                        ↑{cll.upstream_count} ↓{cll.downstream_count}
                                      </span>
                                    </div>
                                  ) : (
                                    <span style={{ color: "var(--text-muted)", fontSize: 12 }}>
                                      —
                                    </span>
                                  )}
                                </td>
                                <td
                                  style={{
                                    color: ownDesc
                                      ? "var(--text-secondary)"
                                      : "var(--text-muted)",
                                  }}
                                >
                                  {ownDesc ? (
                                    ownDesc
                                  ) : cll?.inherited_description &&
                                    cll.inherited_from_node &&
                                    cll.inherited_from_column ? (
                                    <div
                                      style={{
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: 4,
                                      }}
                                    >
                                      <div
                                        style={{
                                          display: "flex",
                                          alignItems: "center",
                                          justifyContent: "space-between",
                                          gap: 8,
                                          flexWrap: "wrap",
                                        }}
                                      >
                                        <span
                                          style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 5,
                                            fontSize: 11,
                                            fontWeight: 600,
                                            color: "var(--info)",
                                          }}
                                        >
                                          <Sparkles size={11} />
                                          Inherited from{" "}
                                          <span className="mono">
                                            {cll.inherited_from_node_name ||
                                              shortNodeName(cll.inherited_from_node)}
                                            .{cll.inherited_from_column}
                                          </span>
                                        </span>
                                        <button
                                          type="button"
                                          className="btn btn-sm"
                                          style={{ padding: "2px 7px", fontSize: 11 }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void copyText(
                                              yamlKey,
                                              buildSchemaYmlSnippet(
                                                nodeDetail.name,
                                                colName,
                                                cll.inherited_description || ""
                                              )
                                            );
                                          }}
                                          title="Copy dbt schema.yml snippet with inherited description"
                                        >
                                          {copiedKey === yamlKey ? (
                                            <Check size={11} color="var(--ok)" />
                                          ) : (
                                            <FileCode2 size={11} color="var(--accent)" />
                                          )}
                                          {copiedKey === yamlKey ? "Copied YAML" : "Copy schema.yml"}
                                        </button>
                                      </div>
                                      <span style={{ color: "var(--text-secondary)" }}>
                                        {cll.inherited_description}
                                      </span>
                                    </div>
                                  ) : (
                                    "—"
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}

              {(inspectorTab === "all" || inspectorTab === "sql") && nodeDetail.compiled_code && (
                <section>
                  <SqlViewer code={nodeDetail.compiled_code} />
                </section>
              )}

              {(inspectorTab === "all" || inspectorTab === "runs") && (
                <section className="card">
                  <div className="card-header">
                    <h3 className="card-title">
                      <Activity size={14} color="var(--accent)" />
                      Run History
                    </h3>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
                      Last {nodeRecentRuns.length}
                    </span>
                  </div>

                  {nodeRecentRuns.length === 0 ? (
                    <div className="empty-state" style={{ padding: "26px 16px" }}>
                      <Activity size={18} color="var(--text-muted)" />
                      <div style={{ fontSize: 13 }}>
                        No runs recorded for this node yet.
                      </div>
                    </div>
                  ) : (
                    <div style={{ overflowX: "auto" }}>
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Status</th>
                            <th>Command</th>
                            <th style={{ width: "26%" }}>Runtime</th>
                            <th>Rows</th>
                            <th>When</th>
                          </tr>
                        </thead>
                        <tbody>
                          {nodeRecentRuns.map((run) => {
                            const st = getStatusMeta(run.status);
                            return (
                              <tr
                                key={`${run.run_id}-${run.generated_at}`}
                                onClick={() => onJumpToRun(run.run_id)}
                                style={{ cursor: "pointer" }}
                              >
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
                                  <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>
                                    dbt {run.command || "run"}
                                  </div>
                                  {run.message && (
                                    <div
                                      className="mono"
                                      style={{
                                        fontSize: 11,
                                        color: st.isFailure ? "var(--err)" : "var(--text-muted)",
                                        marginTop: 2,
                                        maxWidth: 320,
                                        whiteSpace: "nowrap",
                                        overflow: "hidden",
                                        textOverflow: "ellipsis",
                                      }}
                                      title={run.message}
                                    >
                                      {run.message}
                                    </div>
                                  )}
                                </td>
                                <td>
                                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                    <span className="mono" style={{ width: 52, fontSize: 12 }}>
                                      {formatDuration(run.execution_time)}
                                    </span>
                                    <div style={{ flex: 1 }}>
                                      <ExecutionBar
                                        value={run.execution_time || 0}
                                        max={maxNodeRunTime}
                                        color={st.color}
                                      />
                                    </div>
                                  </div>
                                </td>
                                <td className="mono" style={{ color: "var(--text-secondary)", fontSize: 12.5 }}>
                                  {formatNumber(run.rows_affected)}
                                </td>
                                <td
                                  style={{ color: "var(--text-muted)", fontSize: 12 }}
                                  title={formatTimestamp(run.generated_at)}
                                >
                                  {formatRelativeTime(run.generated_at)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        ) : (
          <div className="empty-state" style={{ minHeight: "60vh" }}>
            <Database size={28} color="var(--text-muted)" />
            <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)" }}>
              Pick a model or source from the left
            </div>
            <div style={{ fontSize: 13, maxWidth: 340 }}>
              You&apos;ll see its upstream &amp; downstream lineage, column docs, compiled SQL, and past run timings here.
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
