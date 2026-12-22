import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpLeft,
  Check,
  Code2,
  Copy,
  FileCode2,
  FileText,
  GitFork,
  Link2,
  Sparkles,
  X,
} from "lucide-react";
import type { ColumnLineageEdge, ColumnLineageResponse } from "../api";
import {
  buildColumnLineageMarkdown,
  buildColumnLineageMermaid,
  buildSchemaYmlSnippet,
  getLineageStatusMeta,
  getTransformationMeta,
  shortNodeName,
  tokenizeSqlLine,
} from "../utils/format";

interface ColumnLineagePanelProps {
  data: ColumnLineageResponse | null;
  loading: boolean;
  error: string | null;
  selectedColumn: string;
  onSelectColumnTarget: (nodeId: string, columnName: string) => void;
  onClose: () => void;
  buildDeepLinkUrl: (nodeId: string, columnName: string) => string;
}

function FormulaPreview({ expression }: { expression: string }) {
  const tokens = useMemo(() => tokenizeSqlLine(expression), [expression]);
  return (
    <code className="cll-formula-code">
      {tokens.map((tok, idx) => (
        <span key={idx} className={`tok-${tok.kind}`}>
          {tok.value}
        </span>
      ))}
    </code>
  );
}

function EdgeHopCard({
  edge,
  direction,
  description,
  onNavigate,
}: {
  edge: ColumnLineageEdge;
  direction: "upstream" | "downstream";
  description?: string | null;
  onNavigate: (nodeId: string, columnName: string) => void;
}) {
  const tm = getTransformationMeta(edge.transformation_type);
  const targetNodeId = direction === "upstream" ? edge.source_node_id : edge.target_node_id;
  const targetModelName =
    direction === "upstream"
      ? edge.source_node_name || (edge.source_node_id ? shortNodeName(edge.source_node_id) : "unknown")
      : edge.target_node_name || shortNodeName(edge.target_node_id);
  const targetCol = direction === "upstream" ? edge.source_column : edge.target_column;
  const viaModelName =
    direction === "upstream"
      ? edge.target_node_name || shortNodeName(edge.target_node_id)
      : edge.source_node_name || (edge.source_node_id ? shortNodeName(edge.source_node_id) : "");
  const viaCol = direction === "upstream" ? edge.target_column : edge.source_column;

  const clickable = Boolean(targetNodeId && targetCol);
  const badgeEl = (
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
  );

  return (
    <button
      type="button"
      className="cll-hop-card"
      disabled={!clickable}
      onClick={() => {
        if (targetNodeId && targetCol) {
          onNavigate(targetNodeId, targetCol);
        }
      }}
    >
      <div className="cll-hop-top">
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span className="cll-hop-depth mono">H{edge.depth}</span>
          <span className="mono cll-hop-ident" title={`${targetModelName}.${targetCol || ""}`}>
            <span style={{ color: "var(--text-muted)" }}>{targetModelName}.</span>
            <strong style={{ color: "var(--text-primary)" }}>{targetCol || "—"}</strong>
          </span>
        </div>
        {direction === "downstream" && badgeEl}
      </div>

      {direction === "upstream" && viaModelName && viaCol && (
        <div className="cll-hop-edge-row">
          <span className="mono cll-hop-edge-label" title={`feeds ${viaModelName}.${viaCol}`}>
            ↳ feeds {viaModelName}.{viaCol}
          </span>
          {badgeEl}
        </div>
      )}

      {direction === "downstream" && edge.depth > 1 && viaModelName && viaCol && (
        <div className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
          from {viaModelName}.{viaCol}
        </div>
      )}

      {edge.expression && (
        <div className="cll-hop-formula">
          <FormulaPreview expression={edge.expression} />
        </div>
      )}

      {description && (
        <div className="cll-hop-desc" title={description}>
          {description}
        </div>
      )}
    </button>
  );
}

export function ColumnLineagePanel({
  data,
  loading,
  error,
  selectedColumn,
  onSelectColumnTarget,
  onClose,
  buildDeepLinkUrl,
}: ColumnLineagePanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Clipboard API may be unavailable
    }
  };

  const nodeDescriptionMap = useMemo(() => {
    const map: Record<string, string> = {};
    if (!data) return map;
    for (const n of [...data.upstream.nodes, ...data.downstream.nodes]) {
      if (n.description) {
        map[`${n.unique_id}::${n.column.toLowerCase()}`] = n.description;
      }
    }
    return map;
  }, [data]);

  const handleCopyMarkdown = () => {
    if (!data) return;
    const effectiveDesc = data.column.description || data.column.inherited_description || null;
    const md = buildColumnLineageMarkdown({
      modelName: data.node.name,
      columnName: data.column.name,
      transformationType: data.column.transformation_type,
      expression: data.column.expression,
      description: effectiveDesc,
      upstreamEdges: data.upstream.edges,
      downstreamEdges: data.downstream.edges,
      nodeDescriptions: nodeDescriptionMap,
    });
    void copyText("markdown", md);
  };

  const handleCopyMermaid = () => {
    if (!data) return;
    const mermaid = buildColumnLineageMermaid({
      currentNodeId: data.node.unique_id,
      currentModelName: data.node.name,
      currentColumn: data.column.name,
      upstreamEdges: data.upstream.edges,
      downstreamEdges: data.downstream.edges,
    });
    void copyText("mermaid", mermaid);
  };

  const handleCopySchemaYml = () => {
    if (!data || !data.column.inherited_description) return;
    const snippet = buildSchemaYmlSnippet(
      data.node.name,
      data.column.name,
      data.column.inherited_description
    );
    void copyText("yaml", snippet);
  };

  const handleCopyDeepLink = () => {
    if (!data) return;
    const url = buildDeepLinkUrl(data.node.unique_id, data.column.name);
    void copyText("link", url);
  };

  if (loading && !data) {
    return (
      <section className="card cll-panel" aria-label="Column lineage inspector">
        <div className="card-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <GitFork size={14} color="var(--accent)" />
            <span className="mono" style={{ fontWeight: 600 }}>
              {selectedColumn}
            </span>
            <span style={{ fontSize: 12, color: "var(--text-muted)" }}>
              Loading column lineage...
            </span>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close column lineage panel"
          >
            <X size={15} />
          </button>
        </div>
        <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="skeleton" style={{ height: 52 }} />
          <div className="skeleton" style={{ height: 110 }} />
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card cll-panel" aria-label="Column lineage inspector">
        <div className="card-header">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={14} color="var(--err)" />
            <strong className="mono">{selectedColumn}</strong>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close column lineage panel"
          >
            <X size={15} />
          </button>
        </div>
        <div className="card-body" style={{ color: "var(--err)", fontSize: 13 }}>
          {error}
        </div>
      </section>
    );
  }

  if (!data) return null;

  const tm = getTransformationMeta(data.column.transformation_type);
  const modelStatus = data.model_status;
  const hasModelWarning = Boolean(
    modelStatus && modelStatus.status !== "complete" && modelStatus.warning_message
  );
  const statusMeta = modelStatus ? getLineageStatusMeta(modelStatus.status) : null;

  return (
    <section className="card cll-panel" aria-label="Column lineage inspector">
      {/* Header & Export Toolbar */}
      <div className="card-header" style={{ flexWrap: "wrap", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
          <GitFork size={14} color="var(--accent)" />
          <span className="mono" style={{ fontSize: 13.5, fontWeight: 600 }}>
            <span style={{ color: "var(--text-muted)" }}>{data.node.name}.</span>
            <span style={{ color: "var(--text-primary)" }}>{data.column.name}</span>
          </span>
          {data.column.type && <span className="code-chip">{data.column.type}</span>}
          <span
            className="badge"
            style={{ background: tm.bg, borderColor: tm.border, color: tm.color }}
          >
            {tm.label}
          </span>
          {modelStatus?.dialect && (
            <span className="code-chip" title="SQLGlot dialect">
              {modelStatus.dialect}
            </span>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCopyDeepLink}
            title="Copy shareable link to this column"
          >
            {copiedKey === "link" ? <Check size={12} color="var(--ok)" /> : <Link2 size={12} />}
            {copiedKey === "link" ? "Link Copied" : "Share Link"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCopyMarkdown}
            title="Copy Markdown table for Confluence, Notion, or PR reviews"
          >
            {copiedKey === "markdown" ? (
              <Check size={12} color="var(--ok)" />
            ) : (
              <FileText size={12} />
            )}
            {copiedKey === "markdown" ? "Copied MD" : "Copy Markdown Table"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleCopyMermaid}
            title="Copy Mermaid flowchart LR diagram"
          >
            {copiedKey === "mermaid" ? (
              <Check size={12} color="var(--ok)" />
            ) : (
              <GitFork size={12} />
            )}
            {copiedKey === "mermaid" ? "Copied Mermaid" : "Copy Mermaid Diagram"}
          </button>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close column lineage panel"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {/* Explicit Partial-Lineage / Truncation Warnings */}
        {(data.column.warning || hasModelWarning || data.truncated) && (
          <div className="cll-warning-box">
            <AlertTriangle size={15} color="var(--warn)" style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                <strong style={{ fontSize: 12.5, color: "var(--text-primary)" }}>
                  {data.column.warning
                    ? "Incomplete Column Lineage"
                    : statusMeta?.label || "Partial Lineage"}
                </strong>
                {(data.column.warning?.code || modelStatus?.warning_code) && (
                  <span className="code-chip" style={{ fontSize: 10.5 }}>
                    {data.column.warning?.code || modelStatus?.warning_code}
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.5 }}>
                {data.column.warning?.message || modelStatus?.warning_message}
              </div>
              {data.truncated && (
                <div style={{ fontSize: 12, color: "var(--warn)" }}>
                  Lineage graph exceeded the maximum edge cap and was truncated for safety.
                </div>
              )}
            </div>
          </div>
        )}

        {/* SQL Formula Preview */}
        {data.column.expression && (
          <div className="cll-formula-box">
            <div className="cll-formula-header">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Code2 size={13} color="var(--accent)" />
                <span>SQL Formula</span>
              </span>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => void copyText("formula", data.column.expression || "")}
              >
                {copiedKey === "formula" ? (
                  <Check size={12} color="var(--ok)" />
                ) : (
                  <Copy size={12} />
                )}
                {copiedKey === "formula" ? "Copied" : "Copy"}
              </button>
            </div>
            <div className="cll-formula-body">
              <FormulaPreview expression={data.column.expression} />
            </div>
          </div>
        )}

        {/* Documentation & Inherited Description */}
        {data.column.description ? (
          <div className="cll-doc-box">
            <div className="section-eyebrow" style={{ marginBottom: 4 }}>
              Documented Description
            </div>
            <div style={{ fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>
              {data.column.description}
            </div>
          </div>
        ) : data.column.inherited_description &&
          data.column.inherited_from_node &&
          data.column.inherited_from_column ? (
          <div className="cll-inherited-box">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                flexWrap: "wrap",
                marginBottom: 6,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <Sparkles size={13} color="var(--info)" />
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--info)" }}>
                  Inherited from{" "}
                  <button
                    type="button"
                    className="cll-inline-link mono"
                    onClick={() =>
                      onSelectColumnTarget(
                        data.column.inherited_from_node!,
                        data.column.inherited_from_column!
                      )
                    }
                  >
                    {data.column.inherited_from_node_name ||
                      shortNodeName(data.column.inherited_from_node)}
                    .{data.column.inherited_from_column}
                  </button>
                </span>
              </div>
              <button type="button" className="btn btn-sm" onClick={handleCopySchemaYml}>
                {copiedKey === "yaml" ? (
                  <Check size={12} color="var(--ok)" />
                ) : (
                  <FileCode2 size={12} color="var(--accent)" />
                )}
                {copiedKey === "yaml" ? "Copied schema.yml" : "Copy schema.yml snippet"}
              </button>
            </div>
            <div style={{ fontSize: 13, color: "var(--text-primary)", lineHeight: 1.55 }}>
              {data.column.inherited_description}
            </div>
          </div>
        ) : (
          <div className="cll-doc-box" style={{ color: "var(--text-muted)", fontSize: 12.5 }}>
            No description documented on this column or its upstream lineage path yet.
          </div>
        )}

        {/* Upstream & Downstream Multi-Hop Columns */}
        <div className="cll-columns-grid">
          <div className="cll-side">
            <div className="cll-side-header">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <ArrowUpLeft size={13} color="var(--text-muted)" />
                <strong>Upstream Sources</strong>
              </span>
              <span className="nav-count">{data.upstream.edges.length}</span>
            </div>

            {data.upstream.edges.length === 0 ? (
              <div className="cll-empty-side">
                {data.column.transformation_type === "source"
                  ? data.node.resource_type === "source"
                    ? "Origin source column — no upstream dbt models."
                    : "Computed from a constant/literal expression with no upstream table column."
                  : data.column.warning || hasModelWarning
                    ? "No upstream columns resolved (see lineage warning above)."
                    : "No upstream column edges recorded."}
              </div>
            ) : (
              <div className="cll-hop-list">
                {data.upstream.edges.map((edge, idx) => {
                  const descKey =
                    edge.source_node_id && edge.source_column
                      ? `${edge.source_node_id}::${edge.source_column.toLowerCase()}`
                      : "";
                  return (
                    <EdgeHopCard
                      key={`up-${edge.source_node_id}-${edge.source_column}-${edge.target_node_id}-${edge.target_column}-${idx}`}
                      edge={edge}
                      direction="upstream"
                      description={nodeDescriptionMap[descKey]}
                      onNavigate={onSelectColumnTarget}
                    />
                  );
                })}
              </div>
            )}
          </div>

          <div className="cll-side">
            <div className="cll-side-header">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <ArrowDownRight size={13} color="var(--accent)" />
                <strong>Downstream Impact</strong>
              </span>
              <span className="nav-count">{data.downstream.edges.length}</span>
            </div>

            {data.downstream.edges.length === 0 ? (
              <div className="cll-empty-side">
                No downstream models currently reference this column.
              </div>
            ) : (
              <div className="cll-hop-list">
                {data.downstream.edges.map((edge, idx) => {
                  const descKey = `${edge.target_node_id}::${edge.target_column.toLowerCase()}`;
                  return (
                    <EdgeHopCard
                      key={`down-${edge.source_node_id}-${edge.source_column}-${edge.target_node_id}-${edge.target_column}-${idx}`}
                      edge={edge}
                      direction="downstream"
                      description={nodeDescriptionMap[descKey]}
                      onNavigate={onSelectColumnTarget}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
