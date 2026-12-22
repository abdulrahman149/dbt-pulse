export interface ResourceVisualMeta {
  label: string;
  plural: string;
  color: string;
  bg: string;
  border: string;
}

export function getResourceMeta(resourceType: string): ResourceVisualMeta {
  switch (resourceType?.toLowerCase()) {
    case "model":
      return {
        label: "Model",
        plural: "Models",
        color: "var(--accent)",
        bg: "var(--accent-soft)",
        border: "var(--accent-border)",
      };
    case "source":
      return {
        label: "Source",
        plural: "Sources",
        color: "var(--ok)",
        bg: "var(--ok-soft)",
        border: "var(--ok-border)",
      };
    case "test":
      return {
        label: "Test",
        plural: "Tests",
        color: "var(--warn)",
        bg: "var(--warn-soft)",
        border: "var(--warn-border)",
      };
    case "seed":
      return {
        label: "Seed",
        plural: "Seeds",
        color: "var(--info)",
        bg: "var(--info-soft)",
        border: "var(--info-border)",
      };
    case "snapshot":
      return {
        label: "Snapshot",
        plural: "Snapshots",
        color: "var(--err)",
        bg: "var(--err-soft)",
        border: "var(--err-border)",
      };
    default:
      return {
        label: resourceType || "Node",
        plural: "Nodes",
        color: "var(--text-secondary)",
        bg: "var(--bg-surface-2)",
        border: "var(--border-subtle)",
      };
  }
}

export interface StatusVisualMeta {
  label: string;
  color: string;
  bg: string;
  border: string;
  isFailure: boolean;
  isSuccess: boolean;
}

export function getStatusMeta(status?: string | null): StatusVisualMeta {
  const s = (status || "").toLowerCase();
  if (s === "error" || s === "fail" || s === "failed") {
    return {
      label: s === "fail" ? "Failed" : "Error",
      color: "var(--err)",
      bg: "var(--err-soft)",
      border: "var(--err-border)",
      isFailure: true,
      isSuccess: false,
    };
  }
  if (s === "warn" || s === "warning") {
    return {
      label: "Warn",
      color: "var(--warn)",
      bg: "var(--warn-soft)",
      border: "var(--warn-border)",
      isFailure: false,
      isSuccess: false,
    };
  }
  if (s === "success" || s === "pass" || s === "ok") {
    return {
      label: s === "pass" ? "Passed" : "Success",
      color: "var(--ok)",
      bg: "var(--ok-soft)",
      border: "var(--ok-border)",
      isFailure: false,
      isSuccess: true,
    };
  }
  if (s === "skipped") {
    return {
      label: "Skipped",
      color: "var(--text-muted)",
      bg: "var(--bg-surface-2)",
      border: "var(--border-subtle)",
      isFailure: false,
      isSuccess: false,
    };
  }
  return {
    label: status || "Unknown",
    color: "var(--text-muted)",
    bg: "var(--bg-surface-2)",
    border: "var(--border-subtle)",
    isFailure: false,
    isSuccess: false,
  };
}

export function shortNodeName(uniqueId: string): string {
  const parts = uniqueId.split(".");
  return parts[parts.length - 1] || uniqueId;
}

export function inferResourceTypeFromId(uniqueId: string): string {
  const prefix = uniqueId.split(".")[0];
  if (["model", "source", "test", "seed", "snapshot"].includes(prefix)) {
    return prefix;
  }
  return "model";
}

export function formatDuration(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "—";
  if (seconds < 0.01) return "<0.01s";
  if (seconds < 60) return `${seconds.toFixed(2)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins}m ${rem.toFixed(0)}s`;
}

export function formatNumber(n?: number | null): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return new Intl.NumberFormat("en-US").format(n);
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 0) return date.toLocaleDateString();
  if (diffSec < 45) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function formatTimestamp(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/**
 * Safely format a dbt CLI `--select` command for clipboard copy so untrusted
 * model names from manifest.json cannot inject shell commands or newlines.
 */
export function buildSafeDbtSelectCommand(modelName: string): string {
  const cleaned = [...modelName]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .trim();
  if (!cleaned) return "dbt build";
  if (/^[A-Za-z0-9_.-]+$/.test(cleaned)) {
    return `dbt build --select ${cleaned}`;
  }
  const escaped = cleaned.replace(/'/g, "'\\''");
  return `dbt build --select '${escaped}'`;
}

/* Lightweight SQL syntax highlighter tokenizer */
export type SqlTokenKind =
  | "keyword"
  | "fn"
  | "string"
  | "number"
  | "comment"
  | "ident"
  | "punct";

export interface SqlToken {
  kind: SqlTokenKind;
  value: string;
}

const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "WITH", "AS", "JOIN", "LEFT", "RIGHT", "INNER",
  "OUTER", "FULL", "CROSS", "ON", "AND", "OR", "NOT", "IN", "IS", "NULL",
  "GROUP", "BY", "ORDER", "ASC", "DESC", "HAVING", "LIMIT", "OFFSET",
  "UNION", "ALL", "DISTINCT", "CASE", "WHEN", "THEN", "ELSE", "END",
  "CAST", "OVER", "PARTITION", "QUALIFY", "INTO", "VALUES", "CREATE",
  "TABLE", "VIEW", "INSERT", "UPDATE", "DELETE", "SET", "TRUE", "FALSE",
  "BETWEEN", "LIKE", "ILIKE", "EXISTS", "USING", "CONNECT", "PRIOR",
  "START", "DUAL", "MERGE", "MATCHED", "FETCH", "FIRST", "ROWS", "ONLY",
]);

const SQL_FUNCTIONS = new Set([
  "SUM", "COUNT", "AVG", "MIN", "MAX", "COALESCE", "NULLIF", "ROUND",
  "LOWER", "UPPER", "TRIM", "LENGTH", "SUBSTRING", "SUBSTR", "CONCAT", "DATE_TRUNC",
  "DATE_PART", "EXTRACT", "ROW_NUMBER", "RANK", "DENSE_RANK", "LAG", "LEAD",
  "FIRST_VALUE", "LAST_VALUE", "NOW", "CURRENT_TIMESTAMP", "ABS", "FLOOR", "CEIL",
  "NVL", "NVL2", "DECODE", "SYSDATE", "SYSTIMESTAMP", "TRUNC", "TO_DATE",
  "TO_CHAR", "TO_NUMBER", "LISTAGG", "REGEXP_REPLACE", "SYS_CONNECT_BY_PATH",
]);

const TOKEN_REGEX =
  /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|[(),.;=<>!+\-*/]+|\s+)/g;

export function tokenizeSqlLine(line: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let match: RegExpExecArray | null;
  TOKEN_REGEX.lastIndex = 0;

  while ((match = TOKEN_REGEX.exec(line)) !== null) {
    const val = match[0];
    if (val.startsWith("--") || val.startsWith("/*")) {
      tokens.push({ kind: "comment", value: val });
    } else if (val.startsWith("'") || val.startsWith('"')) {
      tokens.push({ kind: "string", value: val });
    } else if (/^\d/.test(val)) {
      tokens.push({ kind: "number", value: val });
    } else if (/^[A-Za-z_]/.test(val)) {
      const upper = val.toUpperCase();
      if (SQL_KEYWORDS.has(upper)) {
        tokens.push({ kind: "keyword", value: val });
      } else if (SQL_FUNCTIONS.has(upper)) {
        tokens.push({ kind: "fn", value: val });
      } else {
        tokens.push({ kind: "ident", value: val });
      }
    } else {
      tokens.push({ kind: "punct", value: val });
    }
  }
  return tokens;
}

/* ==========================================================================
   Column-Level Lineage (CLL) Visual Metadata & Safe Export Helpers
   ========================================================================== */

export type TransformationType =
  | "passthrough"
  | "renamed"
  | "derived"
  | "source"
  | "unknown";

export type LineageParseStatus = "complete" | "partial" | "skipped" | "failed";

export interface BadgeVisualMeta {
  label: string;
  color: string;
  bg: string;
  border: string;
}

export function getTransformationMeta(type?: string | null): BadgeVisualMeta {
  switch ((type || "").toLowerCase()) {
    case "passthrough":
      return {
        label: "Passthrough",
        color: "var(--ok)",
        bg: "var(--ok-soft)",
        border: "var(--ok-border)",
      };
    case "renamed":
      return {
        label: "Renamed",
        color: "var(--info)",
        bg: "var(--info-soft)",
        border: "var(--info-border)",
      };
    case "derived":
      return {
        label: "Derived",
        color: "var(--accent)",
        bg: "var(--accent-soft)",
        border: "var(--accent-border)",
      };
    case "source":
      return {
        label: "Source",
        color: "var(--warn)",
        bg: "var(--warn-soft)",
        border: "var(--warn-border)",
      };
    default:
      return {
        label: "Unknown",
        color: "var(--text-muted)",
        bg: "var(--bg-surface-2)",
        border: "var(--border-subtle)",
      };
  }
}

export function getLineageStatusMeta(status?: string | null): BadgeVisualMeta {
  switch ((status || "").toLowerCase()) {
    case "complete":
      return {
        label: "CLL Complete",
        color: "var(--ok)",
        bg: "var(--ok-soft)",
        border: "var(--ok-border)",
      };
    case "partial":
      return {
        label: "Partial Lineage",
        color: "var(--warn)",
        bg: "var(--warn-soft)",
        border: "var(--warn-border)",
      };
    case "skipped":
      return {
        label: "Lineage Skipped",
        color: "var(--text-secondary)",
        bg: "var(--bg-surface-2)",
        border: "var(--border-default)",
      };
    case "failed":
      return {
        label: "Lineage Failed",
        color: "var(--err)",
        bg: "var(--err-soft)",
        border: "var(--err-border)",
      };
    default:
      return {
        label: "Lineage Unavailable",
        color: "var(--text-muted)",
        bg: "var(--bg-surface-2)",
        border: "var(--border-subtle)",
      };
  }
}

function stripControlChars(text: string): string {
  return [...text]
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
}

function yamlDoubleQuoted(text: string): string {
  const cleaned = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const escaped = cleaned
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

export function buildSchemaYmlSnippet(
  modelName: string,
  columnName: string,
  description: string
): string {
  const safeModel = stripControlChars(modelName).trim() || "model_name";
  const safeCol = stripControlChars(columnName).trim() || "column_name";
  return [
    "models:",
    `  - name: ${safeModel}`,
    "    columns:",
    `      - name: ${safeCol}`,
    `        description: ${yamlDoubleQuoted(description.trim())}`,
  ].join("\n");
}

function escapeMarkdownCell(text: string | null | undefined): string {
  if (!text) return "—";
  return text
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .trim();
}

export interface ExportLineageEdge {
  source_node_id: string | null;
  source_node_name?: string | null;
  source_column: string | null;
  target_node_id: string;
  target_node_name?: string | null;
  target_column: string;
  transformation_type: string;
  expression: string | null;
  depth: number;
}

export interface ExportLineageNode {
  unique_id: string;
  name: string;
  column: string;
  description?: string | null;
  direction: "upstream" | "current" | "downstream";
  depth: number;
}

export function buildColumnLineageMarkdown(params: {
  modelName: string;
  columnName: string;
  transformationType?: string | null;
  expression?: string | null;
  description?: string | null;
  upstreamEdges: ExportLineageEdge[];
  downstreamEdges: ExportLineageEdge[];
  nodeDescriptions?: Record<string, string>;
}): string {
  const lines: string[] = [
    `### Column Lineage: \`${escapeMarkdownCell(params.modelName)}.${escapeMarkdownCell(params.columnName)}\``,
    "",
  ];
  if (params.description) {
    lines.push(`> ${escapeMarkdownCell(params.description)}`, "");
  }
  lines.push(
    "| Direction | Hop | From | To | Transformation | Formula | Description |",
    "| --- | ---: | --- | --- | --- | --- | --- |"
  );

  const descMap = params.nodeDescriptions || {};
  const addRows = (direction: string, edges: ExportLineageEdge[]) => {
    for (const e of edges) {
      const fromModel = e.source_node_name || (e.source_node_id ? shortNodeName(e.source_node_id) : "—");
      const toModel = e.target_node_name || shortNodeName(e.target_node_id);
      const fromCol = e.source_column ? `\`${escapeMarkdownCell(fromModel)}.${escapeMarkdownCell(e.source_column)}\`` : "*(constant)*";
      const toCol = `\`${escapeMarkdownCell(toModel)}.${escapeMarkdownCell(e.target_column)}\``;
      const formula = e.expression ? `\`${escapeMarkdownCell(e.expression)}\`` : "—";
      const key =
        direction === "Upstream" && e.source_node_id && e.source_column
          ? `${e.source_node_id}::${e.source_column.toLowerCase()}`
          : `${e.target_node_id}::${e.target_column.toLowerCase()}`;
      const desc = escapeMarkdownCell(descMap[key]);
      lines.push(
        `| ${direction} | ${e.depth} | ${fromCol} | ${toCol} | ${getTransformationMeta(e.transformation_type).label} | ${formula} | ${desc} |`
      );
    }
  };

  addRows("Upstream", params.upstreamEdges);
  addRows("Downstream", params.downstreamEdges);

  if (params.upstreamEdges.length === 0 && params.downstreamEdges.length === 0) {
    const formula = params.expression ? `\`${escapeMarkdownCell(params.expression)}\`` : "—";
    lines.push(
      `| Current | 0 | — | \`${escapeMarkdownCell(params.modelName)}.${escapeMarkdownCell(params.columnName)}\` | ${getTransformationMeta(params.transformationType).label} | ${formula} | ${escapeMarkdownCell(params.description)} |`
    );
  }

  return lines.join("\n");
}

function escapeMermaidLabel(text: string): string {
  return stripControlChars(text)
    .replace(/"/g, "'")
    .replace(/[<>]/g, "")
    .replace(/[[\]{}()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildColumnLineageMermaid(params: {
  currentNodeId: string;
  currentModelName: string;
  currentColumn: string;
  upstreamEdges: ExportLineageEdge[];
  downstreamEdges: ExportLineageEdge[];
}): string {
  const lines: string[] = ["flowchart LR"];
  const idMap = new Map<string, string>();

  const getNodeId = (nodeUniqueId: string, modelName: string, col: string): string => {
    const key = `${nodeUniqueId}::${col.toLowerCase()}`;
    const existing = idMap.get(key);
    if (existing) return existing;
    const id = `c${idMap.size}`;
    idMap.set(key, id);
    const label = escapeMermaidLabel(`${modelName}.${col}`);
    lines.push(`  ${id}["${label}"]`);
    return id;
  };

  const currentId = getNodeId(
    params.currentNodeId,
    params.currentModelName,
    params.currentColumn
  );
  lines.push(`  style ${currentId} stroke:#e86a33,stroke-width:2px`);

  const seenEdges = new Set<string>();
  const allEdges = [...params.upstreamEdges, ...params.downstreamEdges];
  for (const e of allEdges) {
    if (!e.source_node_id || !e.source_column) continue;
    const srcName = e.source_node_name || shortNodeName(e.source_node_id);
    const tgtName = e.target_node_name || shortNodeName(e.target_node_id);
    const srcId = getNodeId(e.source_node_id, srcName, e.source_column);
    const tgtId = getNodeId(e.target_node_id, tgtName, e.target_column);
    const edgeKey = `${srcId}->${tgtId}`;
    if (seenEdges.has(edgeKey)) continue;
    seenEdges.add(edgeKey);
    const label = escapeMermaidLabel(e.transformation_type || "derived");
    lines.push(`  ${srcId} -->|${label}| ${tgtId}`);
  }

  return lines.join("\n");
}
