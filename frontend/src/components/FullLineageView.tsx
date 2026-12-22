import { useMemo, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  type Node,
  type Edge,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  Activity,
  ArrowRight,
  GitBranch,
  Layers,
  Search,
  X,
} from "lucide-react";
import type { CatalogItem, NodeDetail } from "../api";
import {
  getResourceMeta,
  getStatusMeta,
  inferResourceTypeFromId,
  shortNodeName,
} from "../utils/format";
import { PulseFlowNode, ResourceIcon, type PulseNodeData } from "./LineageGraph";

const fullDagNodeTypes = {
  pulseNode: PulseFlowNode,
};

interface FullLineageViewProps {
  catalog: CatalogItem[];
  nodeDetailsCache: Record<string, NodeDetail>;
  loadingGraph: boolean;
  latestStatusByNode: Record<string, string>;
  hasBanner: boolean;
  onOpenInCatalog: (uniqueId: string) => void;
  onInspectColumn?: (uniqueId: string, columnName: string) => void;
  onFocusNode?: (uniqueId: string) => void;
}

function collectConnectedSet(
  startId: string,
  adjacency: Record<string, string[]>
): Set<string> {
  const visited = new Set<string>();
  const queue = [startId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const next of adjacency[cur] || []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

function miniMapColor(resourceType: string): string {
  switch (resourceType) {
    case "source":
      return "#59a878";
    case "test":
      return "#d99b3c";
    case "seed":
      return "#789fc2";
    case "snapshot":
      return "#e0615b";
    default:
      return "#e86a33";
  }
}

export function FullLineageView({
  catalog,
  nodeDetailsCache,
  loadingGraph,
  latestStatusByNode,
  hasBanner,
  onOpenInCatalog,
  onInspectColumn,
  onFocusNode,
}: FullLineageViewProps) {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<string>("");
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [showStatusOverlay, setShowStatusOverlay] = useState(true);

  const handleFocusNode = (id: string | null) => {
    setFocusedId(id);
    if (id && onFocusNode) {
      onFocusNode(id);
    }
  };

  const { nodes, edges, parentsMap, childrenMap } = useMemo(() => {
    const pMap: Record<string, string[]> = {};
    const cMap: Record<string, string[]> = {};
    const allIds = new Set<string>();

    const itemById: Record<string, CatalogItem> = {};
    for (const item of catalog) {
      if (typeFilter && item.resource_type !== typeFilter) continue;
      allIds.add(item.unique_id);
      itemById[item.unique_id] = item;
    }

    for (const id of allIds) {
      const detail = nodeDetailsCache[id];
      pMap[id] = (detail?.parents || []).filter((p) => allIds.has(p));
      cMap[id] = (detail?.children || []).filter((c) => allIds.has(c));
    }

    for (const [id, ps] of Object.entries(pMap)) {
      for (const p of ps) {
        if (!cMap[p]) cMap[p] = [];
        if (!cMap[p].includes(id)) cMap[p].push(id);
      }
    }

    const depth: Record<string, number> = {};
    const visiting = new Set<string>();

    const computeDepth = (id: string): number => {
      if (depth[id] !== undefined) return depth[id];
      if (visiting.has(id)) return 0;
      visiting.add(id);
      let d = 0;
      for (const p of pMap[id] || []) {
        d = Math.max(d, computeDepth(p) + 1);
      }
      visiting.delete(id);
      depth[id] = d;
      return d;
    };

    for (const id of allIds) computeDepth(id);

    const layers: Record<number, string[]> = {};
    for (const id of allIds) {
      const layer = depth[id] ?? 0;
      if (!layers[layer]) layers[layer] = [];
      layers[layer].push(id);
    }

    Object.values(layers).forEach((ids) => ids.sort());

    let highlightSet: Set<string> | null = null;
    if (focusedId && allIds.has(focusedId)) {
      const up = collectConnectedSet(focusedId, pMap);
      const down = collectConnectedSet(focusedId, cMap);
      highlightSet = new Set([focusedId, ...up, ...down]);
    } else if (search.trim()) {
      const q = search.toLowerCase();
      highlightSet = new Set(
        [...allIds].filter((id) => {
          const item = itemById[id];
          return (
            item.name.toLowerCase().includes(q) ||
            (item.schema_name || "").toLowerCase().includes(q) ||
            id.toLowerCase().includes(q)
          );
        })
      );
    }

    const colSpacing = 300;
    const rowSpacing = 108;
    const maxLayerSize = Math.max(...Object.values(layers).map((l) => l.length), 1);
    const totalHeight = maxLayerSize * rowSpacing;

    const builtNodes: Node<PulseNodeData>[] = [];
    const builtEdges: Edge[] = [];

    const sortedLayers = Object.keys(layers)
      .map(Number)
      .sort((a, b) => a - b);

    for (const layerIdx of sortedLayers) {
      const ids = layers[layerIdx];
      const layerHeight = ids.length * rowSpacing;
      const yOffset = (totalHeight - layerHeight) / 2;

      ids.forEach((id, rowIdx) => {
        const item = itemById[id];
        builtNodes.push({
          id,
          type: "pulseNode",
          position: {
            x: 60 + layerIdx * colSpacing,
            y: 60 + yOffset + rowIdx * rowSpacing,
          },
          data: {
            label: item?.name || shortNodeName(id),
            uniqueId: id,
            resourceType: item?.resource_type || inferResourceTypeFromId(id),
            schema: item?.schema_name || null,
            status: showStatusOverlay ? latestStatusByNode[id] || null : null,
            isCurrent: focusedId === id,
            isDimmed: highlightSet !== null && !highlightSet.has(id),
          },
        });
      });
    }

    const edgeSet = new Set<string>();
    for (const id of allIds) {
      for (const childId of cMap[id] || []) {
        if (!allIds.has(childId)) continue;
        const key = `${id}->${childId}`;
        if (edgeSet.has(key)) continue;
        edgeSet.add(key);

        const isPathHighlighted =
          highlightSet !== null && highlightSet.has(id) && highlightSet.has(childId);
        const isDimmed = highlightSet !== null && !isPathHighlighted;

        builtEdges.push({
          id: key,
          source: id,
          target: childId,
          type: "smoothstep",
          animated: isPathHighlighted,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: isPathHighlighted ? "#e86a33" : "#8a8174",
            width: 15,
            height: 15,
          },
          style: {
            stroke: isPathHighlighted ? "#e86a33" : "#8a8174",
            strokeWidth: isPathHighlighted ? 2 : 1.35,
            opacity: isDimmed ? 0.16 : 0.82,
          },
        });
      }
    }

    return { nodes: builtNodes, edges: builtEdges, parentsMap: pMap, childrenMap: cMap };
  }, [
    catalog,
    nodeDetailsCache,
    typeFilter,
    focusedId,
    search,
    showStatusOverlay,
    latestStatusByNode,
  ]);

  const focusedNode = focusedId
    ? catalog.find((c) => c.unique_id === focusedId) || null
    : null;
  const focusedDetail = focusedId ? nodeDetailsCache[focusedId] || null : null;

  return (
    <div className={`lineage-workspace ${hasBanner ? "lineage-workspace--with-banner" : ""}`}>
      {/* Floating Control Toolbar */}
      <div className="lineage-floating-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 7, padding: "0 4px" }}>
          <GitBranch size={14} color="var(--accent)" />
          <strong style={{ fontSize: 13 }}>Lineage</strong>
          <span className="nav-count">
            {nodes.length} nodes · {edges.length} edges
          </span>
        </div>

        <div className="input-wrap" style={{ width: 195 }}>
          <Search size={13} className="input-icon" />
          <input
            className="input"
            style={{ paddingTop: 5, paddingBottom: 5, fontSize: 12 }}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setFocusedId(null);
            }}
            placeholder="Find model or schema..."
          />
          {search && (
            <button
              type="button"
              className="input-clear"
              onClick={() => setSearch("")}
              aria-label="Clear filter"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="chip-row">
          {["", "source", "model", "test"].map((t) => (
            <button
              key={t || "all"}
              type="button"
              className={`chip ${typeFilter === t ? "active" : ""}`}
              onClick={() => setTypeFilter(t)}
            >
              {t ? getResourceMeta(t).plural : "All"}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`chip ${showStatusOverlay ? "active" : ""}`}
          onClick={() => setShowStatusOverlay((v) => !v)}
          title="Show latest run status dots on nodes"
        >
          <Activity size={11} />
          Run status
        </button>

        {focusedId && (
          <button type="button" className="btn btn-sm" onClick={() => setFocusedId(null)}>
            <X size={12} /> Clear focus
          </button>
        )}
      </div>

      {/* Main Graph Canvas */}
      {loadingGraph && nodes.length === 0 ? (
        <div className="empty-state" style={{ height: "100%" }}>
          <Layers size={26} color="var(--accent)" />
          <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
            Loading dependency graph...
          </div>
        </div>
      ) : nodes.length === 0 ? (
        <div className="empty-state" style={{ height: "100%" }}>
          <GitBranch size={28} color="var(--text-muted)" />
          <div style={{ fontWeight: 600, fontSize: 15, color: "var(--text-primary)" }}>
            No lineage nodes yet
          </div>
          <div style={{ fontSize: 13 }}>
            Upload a <span className="code-chip">manifest.json</span> to see how your models connect.
          </div>
        </div>
      ) : (
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={fullDagNodeTypes}
          fitView
          fitViewOptions={{ padding: 0.22 }}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, node) =>
            handleFocusNode(focusedId === node.id ? null : node.id)
          }
          onPaneClick={() => handleFocusNode(null)}
        >
          <Background color="var(--dot-grid)" gap={22} size={1.2} />
          <Controls showInteractive={false} />
          <MiniMap
            nodeStrokeWidth={2}
            nodeColor={(n) => {
              const data = n.data as PulseNodeData | undefined;
              return miniMapColor(data?.resourceType || "model");
            }}
            maskColor="rgba(20, 18, 16, 0.35)"
          />
        </ReactFlow>
      )}

      {/* Slide-over Inspector Drawer */}
      {focusedNode && (
        <div className="lineage-drawer">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "13px 16px",
              borderBottom: "1px solid var(--border-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <ResourceIcon type={focusedNode.resource_type} size={14} />
              <strong
                style={{
                  fontSize: 14,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {focusedNode.name}
              </strong>
            </div>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={() => setFocusedId(null)}
              aria-label="Close panel"
            >
              <X size={15} />
            </button>
          </div>

          <div
            style={{
              flex: 1,
              overflowY: "auto",
              padding: 16,
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
              {(() => {
                const rm = getResourceMeta(focusedNode.resource_type);
                return (
                  <span
                    className="badge"
                    style={{ background: rm.bg, borderColor: rm.border, color: rm.color }}
                  >
                    {rm.label}
                  </span>
                );
              })()}
              {latestStatusByNode[focusedNode.unique_id] &&
                (() => {
                  const st = getStatusMeta(latestStatusByNode[focusedNode.unique_id]);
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
              <span className="code-chip">
                {focusedNode.database_name || "db"}.{focusedNode.schema_name || "default"}
              </span>
            </div>

            <p style={{ margin: 0, fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55 }}>
              {focusedNode.description || "No description written yet."}
            </p>

            <div>
              <div className="section-eyebrow" style={{ marginBottom: 7 }}>
                Upstream ({(parentsMap[focusedNode.unique_id] || []).length})
              </div>
              {(parentsMap[focusedNode.unique_id] || []).length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>Root source</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {(parentsMap[focusedNode.unique_id] || []).map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      className="list-item"
                      style={{ padding: "7px 10px", background: "var(--bg-surface-2)" }}
                      onClick={() => handleFocusNode(pid)}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 500 }}>{shortNodeName(pid)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="section-eyebrow" style={{ marginBottom: 7 }}>
                Downstream ({(childrenMap[focusedNode.unique_id] || []).length})
              </div>
              {(childrenMap[focusedNode.unique_id] || []).length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No downstream dependents</div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {(childrenMap[focusedNode.unique_id] || []).map((cid) => (
                    <button
                      key={cid}
                      type="button"
                      className="list-item"
                      style={{ padding: "7px 10px", background: "var(--bg-surface-2)" }}
                      onClick={() => handleFocusNode(cid)}
                    >
                      <span style={{ fontSize: 12.5, fontWeight: 500 }}>{shortNodeName(cid)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {focusedDetail && Object.keys(focusedDetail.columns || {}).length > 0 && (
              <div>
                <div className="section-eyebrow" style={{ marginBottom: 7 }}>
                  Columns ({Object.keys(focusedDetail.columns).length}) · Click for CLL
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
                  {Object.keys(focusedDetail.columns)
                    .slice(0, 14)
                    .map((col) =>
                      onInspectColumn ? (
                        <button
                          key={col}
                          type="button"
                          className="code-chip code-chip--interactive"
                          onClick={() => onInspectColumn(focusedNode.unique_id, col)}
                          title={`Inspect column lineage for ${focusedNode.name}.${col}`}
                        >
                          {col}
                        </button>
                      ) : (
                        <span key={col} className="code-chip">
                          {col}
                        </span>
                      )
                    )}
                </div>
              </div>
            )}
          </div>

          <div
            style={{
              padding: "12px 16px",
              borderTop: "1px solid var(--border-subtle)",
              background: "var(--bg-surface)",
            }}
          >
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: "100%" }}
              onClick={() => onOpenInCatalog(focusedNode.unique_id)}
            >
              Open in Catalog <ArrowRight size={14} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
