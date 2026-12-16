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
  "BETWEEN", "LIKE", "ILIKE", "EXISTS", "USING",
]);

const SQL_FUNCTIONS = new Set([
  "SUM", "COUNT", "AVG", "MIN", "MAX", "COALESCE", "NULLIF", "ROUND",
  "LOWER", "UPPER", "TRIM", "LENGTH", "SUBSTRING", "CONCAT", "DATE_TRUNC",
  "DATE_PART", "EXTRACT", "ROW_NUMBER", "RANK", "DENSE_RANK", "LAG", "LEAD",
  "FIRST_VALUE", "LAST_VALUE", "NOW", "CURRENT_TIMESTAMP", "ABS", "FLOOR", "CEIL",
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
