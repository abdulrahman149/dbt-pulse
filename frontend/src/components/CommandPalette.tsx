import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CornerDownLeft,
  Database,
  GitBranch,
  LayoutDashboard,
  Search,
  Upload,
} from "lucide-react";
import type { CatalogItem, RunSummary } from "../api";
import { formatDuration, formatRelativeTime, getStatusMeta } from "../utils/format";
import { ResourceIcon } from "./LineageGraph";

type NavTab = "overview" | "catalog" | "lineage" | "runs";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  catalog: CatalogItem[];
  runs: RunSummary[];
  onNavigateTab: (tab: NavTab) => void;
  onInspectNode: (uniqueId: string) => void;
  onInspectRun: (runId: string) => void;
  onOpenIngest: () => void;
}

interface PaletteOption {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeColor?: string;
  icon: React.ReactNode;
  action: () => void;
}

export function CommandPalette(props: CommandPaletteProps) {
  if (!props.open) return null;
  return <CommandPaletteInner {...props} />;
}

function CommandPaletteInner({
  onClose,
  catalog,
  runs,
  onNavigateTab,
  onInspectNode,
  onInspectRun,
  onOpenIngest,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const options = useMemo<PaletteOption[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteOption[] = [];

    const navOptions: PaletteOption[] = [
      {
        id: "nav-overview",
        group: "Views",
        title: "Overview",
        subtitle: "Project summary, recent runs & build health",
        icon: <LayoutDashboard size={14} color="var(--accent)" />,
        action: () => onNavigateTab("overview"),
      },
      {
        id: "nav-catalog",
        group: "Views",
        title: "Catalog",
        subtitle: "Models, sources, columns & compiled SQL",
        icon: <Database size={14} color="var(--ok)" />,
        action: () => onNavigateTab("catalog"),
      },
      {
        id: "nav-lineage",
        group: "Views",
        title: "Lineage DAG",
        subtitle: "Project dependency graph",
        icon: <GitBranch size={14} color="var(--info)" />,
        action: () => onNavigateTab("lineage"),
      },
      {
        id: "nav-runs",
        group: "Views",
        title: "Runs",
        subtitle: "Build timings & error logs",
        icon: <Activity size={14} color="var(--warn)" />,
        action: () => onNavigateTab("runs"),
      },
      {
        id: "action-ingest",
        group: "Actions",
        title: "Upload dbt Artifacts",
        subtitle: "manifest.json, run_results.json, or catalog.json",
        icon: <Upload size={14} color="var(--accent)" />,
        action: onOpenIngest,
      },
    ];

    for (const opt of navOptions) {
      if (
        !q ||
        opt.title.toLowerCase().includes(q) ||
        (opt.subtitle || "").toLowerCase().includes(q)
      ) {
        list.push(opt);
      }
    }

    const matchingNodes = catalog
      .filter(
        (c) =>
          !q ||
          c.name.toLowerCase().includes(q) ||
          c.unique_id.toLowerCase().includes(q) ||
          (c.schema_name || "").toLowerCase().includes(q) ||
          (c.description || "").toLowerCase().includes(q)
      )
      .slice(0, q ? 12 : 6);

    for (const node of matchingNodes) {
      list.push({
        id: `node-${node.unique_id}`,
        group: "Catalog",
        title: node.name,
        subtitle: `${node.database_name || "db"}.${node.schema_name || "default"}`,
        badge: node.resource_type,
        icon: <ResourceIcon type={node.resource_type} size={14} />,
        action: () => onInspectNode(node.unique_id),
      });
    }

    const matchingRuns = runs
      .filter(
        (r) =>
          !q ||
          (r.command || "").toLowerCase().includes(q) ||
          r.invocation_id.toLowerCase().includes(q) ||
          r.status.toLowerCase().includes(q)
      )
      .slice(0, 4);

    for (const run of matchingRuns) {
      const st = getStatusMeta(run.status);
      list.push({
        id: `run-${run.id}`,
        group: "Runs",
        title: `dbt ${run.command || "run"} · ${run.invocation_id}`,
        subtitle: `${formatDuration(run.elapsed_time)} · ${formatRelativeTime(run.generated_at)}`,
        badge: st.label,
        badgeColor: st.color,
        icon: <Activity size={14} color={st.color} />,
        action: () => onInspectRun(run.id),
      });
    }

    return list;
  }, [query, catalog, runs, onNavigateTab, onInspectNode, onInspectRun, onOpenIngest]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (options.length > 0 ? (i + 1) % options.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) =>
          options.length > 0 ? (i - 1 + options.length) % options.length : 0
        );
      } else if (e.key === "Enter" && options[activeIndex]) {
        e.preventDefault();
        options[activeIndex].action();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [options, activeIndex, onClose]);

  let cursor = 0;
  const groups: { name: string; items: { opt: PaletteOption; flatIndex: number }[] }[] = [];
  for (const opt of options) {
    let g = groups.find((x) => x.name === opt.group);
    if (!g) {
      g = { name: opt.group, items: [] };
      groups.push(g);
    }
    g.items.push({ opt, flatIndex: cursor++ });
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="cmdk-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="cmdk-input-row">
          <Search size={16} color="var(--accent)" />
          <input
            ref={inputRef}
            className="cmdk-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            placeholder="Jump to a model, source, or run..."
          />
          <span className="kbd">ESC</span>
        </div>

        <div className="cmdk-list">
          {options.length === 0 ? (
            <div className="empty-state" style={{ padding: "30px 16px" }}>
              <span style={{ fontSize: 13 }}>No matches for &ldquo;{query}&rdquo;</span>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.name} style={{ marginBottom: 5 }}>
                <div className="cmdk-group-label">{group.name}</div>
                {group.items.map(({ opt, flatIndex }) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`cmdk-item ${flatIndex === activeIndex ? "selected" : ""}`}
                    onMouseEnter={() => setActiveIndex(flatIndex)}
                    onClick={() => {
                      opt.action();
                      onClose();
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      {opt.icon}
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 500,
                            color: "var(--text-primary)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {opt.title}
                        </div>
                        {opt.subtitle && (
                          <div
                            style={{
                              fontSize: 11.5,
                              color: "var(--text-muted)",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {opt.subtitle}
                          </div>
                        )}
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                      {opt.badge && (
                        <span
                          className="badge"
                          style={{
                            background: "var(--bg-surface-2)",
                            borderColor: "var(--border-subtle)",
                            color: opt.badgeColor || "var(--text-secondary)",
                          }}
                        >
                          {opt.badge}
                        </span>
                      )}
                      {flatIndex === activeIndex && <CornerDownLeft size={13} color="var(--accent)" />}
                    </div>
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
