import { useMemo, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  type Node,
  type Edge,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ArrowDownRight,
  ArrowUpLeft,
  Box,
  Camera,
  Columns3,
  Database,
  FlaskConical,
  Maximize2,
  Minimize2,
  Table2,
} from "lucide-react";
import {
  getResourceMeta,
  getStatusMeta,
  inferResourceTypeFromId,
  shortNodeName,
} from "../utils/format";

export interface PulseNodeData extends Record<string, unknown> {
  label: string;
  uniqueId: string;
  resourceType: string;
  schema?: string | null;
  status?: string | null;
  isCurrent?: boolean;
  isDimmed?: boolean;
  roleTag?: string;
}

export function ResourceIcon({
  type,
  size = 13,
}: {
  type: string;
  size?: number;
}) {
  const color = getResourceMeta(type).color;
  switch (type) {
    case "source":
      return <Database size={size} color={color} />;
    case "test":
      return <FlaskConical size={size} color={color} />;
    case "seed":
      return <Table2 size={size} color={color} />;
    case "snapshot":
      return <Camera size={size} color={color} />;
    default:
      return <Box size={size} color={color} />;
  }
}

export function PulseFlowNode({ data }: NodeProps<Node<PulseNodeData>>) {
  const resMeta = getResourceMeta(data.resourceType);
  const statusMeta = data.status ? getStatusMeta(data.status) : null;

  return (
    <div
      className={[
        "dag-node",
        data.isCurrent ? "dag-node--current" : "",
        data.isDimmed ? "dag-node--dimmed" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="dag-node-accent" style={{ background: resMeta.color }} />
      <Handle
        type="target"
        position={Position.Left}
        style={{
          width: 7,
          height: 7,
          background: "var(--bg-surface)",
          border: `1.5px solid ${resMeta.color}`,
        }}
      />

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 4,
          paddingLeft: 4,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <ResourceIcon type={data.resourceType} size={11} />
          <span
            style={{
              fontSize: 10,
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              color: resMeta.color,
            }}
          >
            {resMeta.label}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {data.roleTag && (
            <span
              style={{
                fontSize: 9.5,
                padding: "1px 5px",
                borderRadius: 4,
                background: "var(--bg-surface-3)",
                color: "var(--text-secondary)",
                fontWeight: 500,
              }}
            >
              {data.roleTag}
            </span>
          )}
          {statusMeta && (
            <span
              title={`Latest status: ${statusMeta.label}`}
              className="status-dot"
              style={{ background: statusMeta.color }}
            />
          )}
        </div>
      </div>

      <div
        style={{
          fontWeight: 600,
          fontSize: 13,
          color: "var(--text-primary)",
          paddingLeft: 4,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
        title={data.uniqueId}
      >
        {data.label}
      </div>

      {data.schema && (
        <div
          className="mono"
          style={{
            fontSize: 10.5,
            color: "var(--text-muted)",
            marginTop: 2,
            paddingLeft: 4,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {data.schema}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        style={{
          width: 7,
          height: 7,
          background: "var(--bg-surface)",
          border: `1.5px solid ${resMeta.color}`,
        }}
      />
    </div>
  );
}

const nodeTypesMap = {
  pulseNode: PulseFlowNode,
};

interface LineageGraphProps {
  currentId: string;
  currentName: string;
  currentResourceType?: string;
  currentSchema?: string | null;
  parents: string[];
  childrenIds: string[];
  nodeLookup?: Record<string, { resource_type: string; schema_name: string | null }>;
  statusLookup?: Record<string, string>;
  onSelectNode: (uniqueId: string) => void;
  columnCount?: number;
  onInspectColumns?: () => void;
}

export function LineageGraph({
  currentId,
  currentName,
  currentResourceType = "model",
  currentSchema,
  parents,
  childrenIds,
  nodeLookup = {},
  statusLookup = {},
  onSelectNode,
  columnCount = 0,
  onInspectColumns,
}: LineageGraphProps) {
  const [expanded, setExpanded] = useState(false);

  const { nodes, edges } = useMemo(() => {
    const builtNodes: Node<PulseNodeData>[] = [];
    const builtEdges: Edge[] = [];
    const verticalGap = 94;
    const maxRows = Math.max(parents.length, childrenIds.length, 1);
    const totalHeight = (maxRows - 1) * verticalGap;

    const parentStart = (totalHeight - (Math.max(parents.length, 1) - 1) * verticalGap) / 2;
    parents.forEach((pid, idx) => {
      const info = nodeLookup[pid];
      const rType = info?.resource_type || inferResourceTypeFromId(pid);
      builtNodes.push({
        id: pid,
        type: "pulseNode",
        position: { x: 20, y: 20 + parentStart + idx * verticalGap },
        data: {
          label: shortNodeName(pid),
          uniqueId: pid,
          resourceType: rType,
          schema: info?.schema_name || null,
          status: statusLookup[pid] || null,
          roleTag: "Upstream",
        },
      });
      builtEdges.push({
        id: `${pid}->${currentId}`,
        source: pid,
        target: currentId,
        type: "smoothstep",
        markerEnd: { type: MarkerType.ArrowClosed, color: "#a89f91", width: 15, height: 15 },
        style: { stroke: "#8a8174", strokeWidth: 1.5 },
      });
    });

    builtNodes.push({
      id: currentId,
      type: "pulseNode",
      position: { x: 310, y: 20 + totalHeight / 2 },
      data: {
        label: currentName,
        uniqueId: currentId,
        resourceType: currentResourceType,
        schema: currentSchema || null,
        status: statusLookup[currentId] || null,
        isCurrent: true,
        roleTag: "Current",
      },
    });

    const childStart = (totalHeight - (Math.max(childrenIds.length, 1) - 1) * verticalGap) / 2;
    childrenIds.forEach((cid, idx) => {
      const info = nodeLookup[cid];
      const rType = info?.resource_type || inferResourceTypeFromId(cid);
      builtNodes.push({
        id: cid,
        type: "pulseNode",
        position: { x: 600, y: 20 + childStart + idx * verticalGap },
        data: {
          label: shortNodeName(cid),
          uniqueId: cid,
          resourceType: rType,
          schema: info?.schema_name || null,
          status: statusLookup[cid] || null,
          roleTag: "Downstream",
        },
      });
      builtEdges.push({
        id: `${currentId}->${cid}`,
        source: currentId,
        target: cid,
        type: "smoothstep",
        markerEnd: { type: MarkerType.ArrowClosed, color: "#e86a33", width: 15, height: 15 },
        style: { stroke: "#e86a33", strokeWidth: 1.6, opacity: 0.85 },
      });
    });

    return { nodes: builtNodes, edges: builtEdges };
  }, [
    currentId,
    currentName,
    currentResourceType,
    currentSchema,
    parents,
    childrenIds,
    nodeLookup,
    statusLookup,
  ]);

  return (
    <div className="card" style={{ background: "var(--bg-code)" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "9px 14px",
          borderBottom: "1px solid var(--border-subtle)",
          background: "var(--bg-surface)",
          fontSize: 12,
          color: "var(--text-secondary)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <ArrowUpLeft size={13} color="var(--text-muted)" />
            <strong className="mono" style={{ color: "var(--text-primary)" }}>
              {parents.length}
            </strong>{" "}
            upstream
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <ArrowDownRight size={13} color="var(--accent)" />
            <strong className="mono" style={{ color: "var(--text-primary)" }}>
              {childrenIds.length}
            </strong>{" "}
            downstream
          </span>
          <span style={{ color: "var(--text-muted)" }}>Click any node to jump</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {onInspectColumns && columnCount > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={onInspectColumns}
              title="Open column-level lineage for this node"
            >
              <Columns3 size={12} color="var(--accent)" />
              Column Lineage ({columnCount})
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setExpanded((e) => !e)}
          >
            {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            {expanded ? "Compact" : "Expand"}
          </button>
        </div>
      </div>

      <div style={{ height: expanded ? 460 : 285, transition: "height 0.2s ease" }}>
        <ReactFlow
          key={`${currentId}-${expanded ? "lg" : "sm"}`}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypesMap}
          fitView
          fitViewOptions={{ padding: 0.24 }}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, node) => {
            if (node.id !== currentId) onSelectNode(node.id);
          }}
        >
          <Background color="var(--dot-grid)" gap={20} size={1.2} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}
