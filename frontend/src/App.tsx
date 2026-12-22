import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Database,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Moon,
  RefreshCw,
  Search,
  Sun,
  Upload,
  WifiOff,
} from "lucide-react";
import {
  API_BASE,
  clearStoredConnection,
  DEMO_CATALOG,
  DEMO_NODE_DETAILS,
  DEMO_RUN_RESULTS,
  DEMO_RUNS,
  fetchCatalog,
  fetchColumnLineage,
  fetchLineage,
  fetchNodeDetail,
  fetchRunDetail,
  fetchRuns,
  getDemoColumnLineage,
  getDemoNodeCllPayload,
  getDemoNodeRecentRuns,
  loadStoredConnection,
  saveStoredConnection,
  type CatalogItem,
  type ColumnLineageModelStatus,
  type ColumnLineageResponse,
  type ColumnLineageSummaryItem,
  type NodeDetail,
  type NodeRunHistoryItem,
  type ProjectConnection,
  type RunNodeResult,
  type RunSummary,
} from "./api";
import { CatalogView } from "./components/CatalogView";
import { CommandPalette } from "./components/CommandPalette";
import { ConnectModal } from "./components/ConnectModal";
import { IngestModal } from "./components/IngestModal";
import { OverviewView } from "./components/OverviewView";
import { RunsView } from "./components/RunsView";

const FullLineageView = lazy(() =>
  import("./components/FullLineageView").then((m) => ({ default: m.FullLineageView }))
);

type TabKey = "overview" | "catalog" | "lineage" | "runs";
type ThemeMode = "dark" | "light";

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem("dbt-pulse-theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage access issues
  }
  return "dark";
}

function getInitialUrlState(): {
  tab: TabKey;
  node: string | null;
  col: string | null;
  demo: boolean;
} {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawTab = params.get("tab");
    const node = params.get("node")?.trim() || null;
    const col = params.get("col")?.trim() || null;
    const demo = params.get("demo") === "1";
    const validTabs: TabKey[] = ["overview", "catalog", "lineage", "runs"];
    let tab: TabKey = "overview";
    if (rawTab && validTabs.includes(rawTab as TabKey)) {
      tab = rawTab as TabKey;
    } else if (node || col) {
      tab = "catalog";
    }
    return { tab, node, col, demo };
  } catch {
    return { tab: "overview", node: null, col: null, demo: false };
  }
}

export default function App() {
  const initialUrl = useMemo(() => getInitialUrlState(), []);
  const [tab, setTab] = useState<TabKey>(initialUrl.tab);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [connection, setConnection] = useState<ProjectConnection | null>(loadStoredConnection);
  const [demoMode, setDemoMode] = useState(initialUrl.demo);
  const [apiError, setApiError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [ingestOpen, setIngestOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);

  // Apply theme attribute to document root
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem("dbt-pulse-theme", theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Live API state
  const [liveCatalog, setLiveCatalog] = useState<CatalogItem[]>([]);
  const [liveFilteredCatalog, setLiveFilteredCatalog] = useState<CatalogItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialUrl.node);
  const [selectedColumn, setSelectedColumn] = useState<string | null>(initialUrl.col);
  const [liveNodeDetail, setLiveNodeDetail] = useState<{
    id: string;
    node: NodeDetail;
    recentRuns: NodeRunHistoryItem[];
    columnLineageStatus: ColumnLineageModelStatus | null;
    columnLineageSummary: Record<string, ColumnLineageSummaryItem>;
  } | null>(null);
  const [liveColumnLineage, setLiveColumnLineage] = useState<{
    key: string;
    data: ColumnLineageResponse | null;
    error: string | null;
  } | null>(null);
  const [liveNodeDetailsCache, setLiveNodeDetailsCache] = useState<Record<string, NodeDetail>>({});
  const [lineageLoadedKey, setLineageLoadedKey] = useState<string | null>(null);
  const [lineageErrorKey, setLineageErrorKey] = useState<string | null>(null);

  // Runs live state
  const [liveRuns, setLiveRuns] = useState<RunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [liveRunResults, setLiveRunResults] = useState<{
    runId: string;
    results: RunNodeResult[];
  } | null>(null);
  const [liveLatestRunResults, setLiveLatestRunResults] = useState<RunNodeResult[]>([]);

  // Global keyboard shortcut for Command Palette (Cmd+K / Ctrl+K)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdkOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Fetch core workspace data when live & connected
  useEffect(() => {
    if (demoMode || !connection) return;
    let cancelled = false;
    const { projectId, apiKey } = connection;

    const run = async () => {
      try {
        const [catalogData, runsData] = await Promise.all([
          fetchCatalog(projectId, apiKey, "", "", 1000),
          fetchRuns(projectId, apiKey, 50),
        ]);
        if (cancelled) return;
        setApiError(null);
        setLiveCatalog(catalogData);
        setLiveRuns(runsData);

        if (catalogData.length > 0) {
          setSelectedId((prev) =>
            prev && catalogData.some((c) => c.unique_id === prev)
              ? prev
              : catalogData[0].unique_id
          );
        }
        if (runsData.length > 0) {
          const latestId = runsData[0].id;
          setSelectedRunId((prev) =>
            prev && runsData.some((r) => r.id === prev) ? prev : latestId
          );
          try {
            const latestDetail = await fetchRunDetail(projectId, apiKey, latestId);
            if (!cancelled) setLiveLatestRunResults(latestDetail.results);
          } catch {
            if (!cancelled) setLiveLatestRunResults([]);
          }
        } else {
          setLiveLatestRunResults([]);
        }
      } catch (err) {
        if (!cancelled) {
          setApiError(
            err instanceof Error
              ? err.message
              : `Could not reach dbt-pulse API at ${API_BASE}`
          );
        }
      } finally {
        if (!cancelled) setRefreshing(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [demoMode, connection, refreshNonce]);

  const handleConnected = useCallback((conn: ProjectConnection) => {
    saveStoredConnection(conn);
    setConnection(conn);
    setDemoMode(false);
    setApiError(null);
    setLiveCatalog([]);
    setLiveRuns([]);
    setLiveNodeDetail(null);
    setLiveColumnLineage(null);
    setSelectedColumn(null);
    setLiveNodeDetailsCache({});
    setLineageLoadedKey(null);
    setLineageErrorKey(null);
    setLiveRunResults(null);
    setLiveLatestRunResults([]);
    setRefreshNonce((n) => n + 1);
  }, []);

  const handleDisconnect = useCallback(() => {
    clearStoredConnection();
    setConnection(null);
    setApiError(null);
    setLiveCatalog([]);
    setLiveRuns([]);
    setLiveNodeDetail(null);
    setLiveColumnLineage(null);
    setSelectedColumn(null);
    setLiveNodeDetailsCache({});
    setLineageLoadedKey(null);
    setLineageErrorKey(null);
    setLiveRunResults(null);
    setLiveLatestRunResults([]);
  }, []);

  const triggerRefresh = useCallback(() => {
    if (demoMode || !connection) return;
    setRefreshing(true);
    setRefreshNonce((n) => n + 1);
  }, [demoMode, connection]);

  // Backend search for Catalog view
  useEffect(() => {
    if (demoMode || !connection || (!query.trim() && !typeFilter)) return;
    let cancelled = false;

    fetchCatalog(connection.projectId, connection.apiKey, query, typeFilter)
      .then((data) => {
        if (!cancelled) setLiveFilteredCatalog(data);
      })
      .catch(() => {
        if (!cancelled) setLiveFilteredCatalog(null);
      });

    return () => {
      cancelled = true;
    };
  }, [query, typeFilter, demoMode, connection, refreshNonce]);

  const allCatalog = demoMode ? DEMO_CATALOG : liveCatalog;
  const runs = demoMode ? DEMO_RUNS : liveRuns;
  const latestRunResults = useMemo(
    () => (demoMode ? DEMO_RUN_RESULTS[DEMO_RUNS[0].id] || [] : liveLatestRunResults),
    [demoMode, liveLatestRunResults]
  );

  const effectiveSelectedId = useMemo(() => {
    if (selectedId && allCatalog.some((c) => c.unique_id === selectedId)) {
      return selectedId;
    }
    return allCatalog[0]?.unique_id || null;
  }, [selectedId, allCatalog]);

  const effectiveSelectedRunId = useMemo(() => {
    if (selectedRunId && runs.some((r) => r.id === selectedRunId)) {
      return selectedRunId;
    }
    return runs[0]?.id || null;
  }, [selectedRunId, runs]);

  const filteredCatalog = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q && !typeFilter) return allCatalog;
    if (!demoMode && liveFilteredCatalog) return liveFilteredCatalog;
    return allCatalog.filter((item) => {
      if (typeFilter && item.resource_type !== typeFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.description || "").toLowerCase().includes(q) ||
        (item.schema_name || "").toLowerCase().includes(q)
      );
    });
  }, [allCatalog, query, typeFilter, demoMode, liveFilteredCatalog]);

  // Fetch selected node detail when live
  useEffect(() => {
    if (demoMode || !connection || !effectiveSelectedId) return;
    let cancelled = false;

    fetchNodeDetail(connection.projectId, connection.apiKey, effectiveSelectedId)
      .then((res) => {
        if (cancelled) return;
        setLiveNodeDetail({
          id: effectiveSelectedId,
          node: res.node,
          recentRuns: res.recent_runs || [],
          columnLineageStatus: res.column_lineage_status ?? null,
          columnLineageSummary: res.column_lineage_summary ?? {},
        });
        setLiveNodeDetailsCache((prev) => ({
          ...prev,
          [res.node.unique_id]: res.node,
        }));
      })
      .catch(() => {
        // ignore transient error
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveSelectedId, demoMode, connection, refreshNonce]);

  // Fetch multi-hop column lineage when a column is selected
  const activeCllKey =
    effectiveSelectedId && selectedColumn
      ? `${effectiveSelectedId}::${selectedColumn.toLowerCase()}::${refreshNonce}`
      : null;

  useEffect(() => {
    if (demoMode || !connection || !effectiveSelectedId || !selectedColumn || !activeCllKey) {
      return;
    }
    let cancelled = false;

    fetchColumnLineage(
      connection.projectId,
      connection.apiKey,
      effectiveSelectedId,
      selectedColumn
    )
      .then((data) => {
        if (!cancelled) {
          setLiveColumnLineage({ key: activeCllKey, data, error: null });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLiveColumnLineage({
            key: activeCllKey,
            data: null,
            error: err instanceof Error ? err.message : "Failed to load column lineage.",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [demoMode, connection, effectiveSelectedId, selectedColumn, activeCllKey]);

  // Keep URL query parameters synchronized for shareable deep links
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (tab === "overview") {
        url.searchParams.delete("tab");
      } else {
        url.searchParams.set("tab", tab);
      }
      if (tab === "catalog" && effectiveSelectedId) {
        url.searchParams.set("node", effectiveSelectedId);
        if (selectedColumn) {
          url.searchParams.set("col", selectedColumn);
        } else {
          url.searchParams.delete("col");
        }
      } else {
        url.searchParams.delete("node");
        url.searchParams.delete("col");
      }
      if (demoMode) {
        url.searchParams.set("demo", "1");
      } else {
        url.searchParams.delete("demo");
      }
      window.history.replaceState({}, "", url.toString());
    } catch {
      // ignore history errors in restricted frames
    }
  }, [tab, effectiveSelectedId, selectedColumn, demoMode]);

  // Fetch selected run detail when live
  useEffect(() => {
    if (demoMode || !connection || !effectiveSelectedRunId) return;
    let cancelled = false;

    fetchRunDetail(connection.projectId, connection.apiKey, effectiveSelectedRunId)
      .then((res) => {
        if (!cancelled) {
          setLiveRunResults({
            runId: effectiveSelectedRunId,
            results: res.results || [],
          });
        }
      })
      .catch(() => {
        // ignore transient error
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveSelectedRunId, demoMode, connection, refreshNonce]);

  // Fetch full project lineage in a single lightweight request when viewing Lineage DAG
  const currentLineageKey = connection ? `${connection.projectId}:${refreshNonce}` : null;

  useEffect(() => {
    if (
      demoMode ||
      !connection ||
      tab !== "lineage" ||
      !currentLineageKey ||
      lineageLoadedKey === currentLineageKey
    ) {
      return;
    }
    let cancelled = false;

    fetchLineage(connection.projectId, connection.apiKey)
      .then((nodes) => {
        if (cancelled) return;
        setLiveNodeDetailsCache((prev) => {
          const next = { ...prev };
          for (const n of nodes) {
            const existing = prev[n.unique_id];
            next[n.unique_id] = {
              unique_id: n.unique_id,
              resource_type: n.resource_type,
              name: n.name,
              package_name: existing?.package_name ?? null,
              database_name: n.database_name,
              schema_name: n.schema_name,
              description: n.description,
              parent_count: n.parents.length,
              child_count: n.children.length,
              updated_at: existing?.updated_at ?? "",
              compiled_code: existing?.compiled_code ?? null,
              columns: existing?.columns ?? {},
              parents: n.parents,
              children: n.children,
            };
          }
          return next;
        });
        setLineageErrorKey(null);
        setLineageLoadedKey(currentLineageKey);
      })
      .catch(() => {
        if (!cancelled) setLineageErrorKey(currentLineageKey);
      });

    return () => {
      cancelled = true;
    };
  }, [demoMode, connection, tab, currentLineageKey, lineageLoadedKey]);

  const nodeDetail = useMemo(() => {
    if (!effectiveSelectedId) return null;
    if (demoMode) return DEMO_NODE_DETAILS[effectiveSelectedId] || null;
    if (liveNodeDetail?.id === effectiveSelectedId) return liveNodeDetail.node;
    return liveNodeDetailsCache[effectiveSelectedId] || null;
  }, [effectiveSelectedId, demoMode, liveNodeDetail, liveNodeDetailsCache]);

  const nodeRecentRuns = useMemo(() => {
    if (!effectiveSelectedId) return [];
    if (demoMode) return getDemoNodeRecentRuns(effectiveSelectedId);
    if (liveNodeDetail?.id === effectiveSelectedId) return liveNodeDetail.recentRuns;
    return [];
  }, [effectiveSelectedId, demoMode, liveNodeDetail]);

  const demoNodeCll = useMemo(() => {
    if (!demoMode || !effectiveSelectedId) return null;
    return getDemoNodeCllPayload(effectiveSelectedId);
  }, [demoMode, effectiveSelectedId]);

  const columnLineageStatus = useMemo(() => {
    if (!effectiveSelectedId) return null;
    if (demoMode) return demoNodeCll?.column_lineage_status ?? null;
    if (liveNodeDetail?.id === effectiveSelectedId) {
      return liveNodeDetail.columnLineageStatus;
    }
    return null;
  }, [effectiveSelectedId, demoMode, demoNodeCll, liveNodeDetail]);

  const columnLineageSummary = useMemo(() => {
    if (!effectiveSelectedId) return {};
    if (demoMode) return demoNodeCll?.column_lineage_summary ?? {};
    if (liveNodeDetail?.id === effectiveSelectedId) {
      return liveNodeDetail.columnLineageSummary;
    }
    return {};
  }, [effectiveSelectedId, demoMode, demoNodeCll, liveNodeDetail]);

  const columnLineageData = useMemo(() => {
    if (!effectiveSelectedId || !selectedColumn) return null;
    if (demoMode) return getDemoColumnLineage(effectiveSelectedId, selectedColumn);
    if (liveColumnLineage?.key === activeCllKey) return liveColumnLineage.data;
    return null;
  }, [effectiveSelectedId, selectedColumn, demoMode, liveColumnLineage, activeCllKey]);

  const loadingColumnLineage =
    !demoMode &&
    Boolean(activeCllKey) &&
    liveColumnLineage?.key !== activeCllKey;

  const columnLineageError =
    !demoMode && liveColumnLineage?.key === activeCllKey
      ? liveColumnLineage.error
      : null;

  const runResults = useMemo(() => {
    if (!effectiveSelectedRunId) return [];
    if (demoMode) return DEMO_RUN_RESULTS[effectiveSelectedRunId] || [];
    if (liveRunResults?.runId === effectiveSelectedRunId) return liveRunResults.results;
    return [];
  }, [effectiveSelectedRunId, demoMode, liveRunResults]);

  const nodeDetailsCache = demoMode ? DEMO_NODE_DETAILS : liveNodeDetailsCache;
  const loadingNodeDetail =
    !demoMode && Boolean(effectiveSelectedId) && liveNodeDetail?.id !== effectiveSelectedId;
  const loadingRunDetail =
    !demoMode && Boolean(effectiveSelectedRunId) && liveRunResults?.runId !== effectiveSelectedRunId;
  const loadingGraph =
    !demoMode &&
    Boolean(connection) &&
    tab === "lineage" &&
    Boolean(currentLineageKey) &&
    lineageLoadedKey !== currentLineageKey &&
    lineageErrorKey !== currentLineageKey;

  const latestStatusByNode = useMemo(() => {
    const map: Record<string, string> = {};
    for (const r of latestRunResults) {
      map[r.unique_id] = r.status;
    }
    return map;
  }, [latestRunResults]);

  const latestFailedCount = runs[0]?.failed_nodes || 0;
  const projectName = demoMode
    ? "demo_shop"
    : connection?.projectName || allCatalog[0]?.package_name || "disconnected";

  const statusDotColor =
    (!connection && !demoMode) || (apiError && !demoMode)
      ? "var(--text-muted)"
      : latestFailedCount > 0
        ? "var(--err)"
        : runs[0]?.status === "warn"
          ? "var(--warn)"
          : "var(--ok)";

  const needsAuthBanner = !demoMode && !connection;
  const hasBanner = Boolean(apiError || demoMode || needsAuthBanner);

  const handleSelectCatalogNode = useCallback((uniqueId: string) => {
    setSelectedId(uniqueId);
    setSelectedColumn(null);
  }, []);

  const handleInspectNode = useCallback((uniqueId: string) => {
    setSelectedId(uniqueId);
    setSelectedColumn(null);
    setTab("catalog");
  }, []);

  const handleInspectColumn = useCallback((uniqueId: string, columnName: string) => {
    setSelectedId(uniqueId);
    setSelectedColumn(columnName);
    setTab("catalog");
  }, []);

  const handleFocusLineageNode = useCallback(
    (uniqueId: string) => {
      if (demoMode || !connection) return;
      const cached = liveNodeDetailsCache[uniqueId];
      if (cached && Object.keys(cached.columns || {}).length > 0) return;
      fetchNodeDetail(connection.projectId, connection.apiKey, uniqueId)
        .then((res) => {
          setLiveNodeDetailsCache((prev) => ({
            ...prev,
            [res.node.unique_id]: res.node,
          }));
        })
        .catch(() => {
          // ignore transient error
        });
    },
    [demoMode, connection, liveNodeDetailsCache]
  );

  const buildDeepLinkUrl = useCallback(
    (nodeId: string, columnName: string) => {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("tab", "catalog");
        url.searchParams.set("node", nodeId);
        url.searchParams.set("col", columnName);
        if (demoMode) {
          url.searchParams.set("demo", "1");
        } else {
          url.searchParams.delete("demo");
        }
        return url.toString();
      } catch {
        return `?tab=catalog&node=${encodeURIComponent(nodeId)}&col=${encodeURIComponent(columnName)}`;
      }
    },
    [demoMode]
  );

  const handleInspectRun = (runId: string) => {
    setSelectedRunId(runId);
    setTab("runs");
  };

  return (
    <div className="app-shell">
      {/* Topbar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand" onClick={() => setTab("overview")}>
            <div className="brand-mark">
              <Activity size={15} strokeWidth={2.3} />
            </div>
            <span className="brand-title">dbt-pulse</span>
          </div>

          <span className="brand-sep">/</span>

          <div
            className="project-pill"
            title={demoMode ? "Viewing sample project" : "Connected dbt project"}
          >
            <span className="status-dot" style={{ background: statusDotColor }} />
            <span className="mono" style={{ color: "var(--text-primary)", fontSize: 12 }}>
              {projectName}
            </span>
            {demoMode && (
              <span style={{ fontSize: 10.5, color: "var(--accent)", fontWeight: 600 }}>
                sample
              </span>
            )}
          </div>
        </div>

        {/* Underline Navigation Tabs */}
        <nav className="nav-tabs" aria-label="Primary navigation">
          <button
            type="button"
            className={`nav-tab ${tab === "overview" ? "active" : ""}`}
            onClick={() => setTab("overview")}
          >
            <LayoutDashboard size={14} />
            Overview
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === "catalog" ? "active" : ""}`}
            onClick={() => setTab("catalog")}
          >
            <Database size={14} />
            Catalog
            {allCatalog.length > 0 && <span className="nav-count">{allCatalog.length}</span>}
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === "lineage" ? "active" : ""}`}
            onClick={() => setTab("lineage")}
          >
            <GitBranch size={14} />
            Lineage
          </button>
          <button
            type="button"
            className={`nav-tab ${tab === "runs" ? "active" : ""}`}
            onClick={() => setTab("runs")}
          >
            <Activity size={14} />
            Runs
            {latestFailedCount > 0 ? (
              <span className="nav-count nav-count--alert">{latestFailedCount} err</span>
            ) : runs.length > 0 ? (
              <span className="nav-count">{runs.length}</span>
            ) : null}
          </button>
        </nav>

        {/* Right Utilities */}
        <div className="topbar-right">
          <button
            type="button"
            className="cmdk-trigger"
            onClick={() => setCmdkOpen(true)}
            title="Jump to anything (Ctrl+K)"
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <Search size={13} />
              Search...
            </span>
            <span className="kbd">Ctrl K</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setConnectOpen(true)}
            title={connection ? "Switch or disconnect project API key" : "Connect project API key"}
          >
            <KeyRound size={13} color={connection ? "var(--ok)" : "var(--accent)"} />
            {connection ? "Connected" : "Connect"}
          </button>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setIngestOpen(true)}
            title="Upload manifest.json or run_results.json"
          >
            <Upload size={13} color="var(--accent)" />
            Upload
          </button>

          <button
            type="button"
            className="btn btn-icon"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title={theme === "dark" ? "Switch to warm paper light mode" : "Switch to warm charcoal dark mode"}
            aria-label="Toggle color theme"
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>

          <button
            type="button"
            className="btn btn-icon"
            onClick={triggerRefresh}
            disabled={refreshing || demoMode || !connection}
            title="Refresh data"
            aria-label="Refresh"
          >
            <RefreshCw size={13} className={refreshing ? "spin" : ""} />
          </button>
        </div>
      </header>

      {/* Connection / Auth / Sample Mode Banner */}
      {needsAuthBanner && (
        <div className="banner banner--info">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <KeyRound size={14} color="var(--accent)" />
            <span>
              Connect with your project <span className="mono">X-API-Key</span> to view live data from{" "}
              <span className="mono">{API_BASE}</span>, or explore offline sample data.
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setConnectOpen(true)}>
              Connect API Key
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setDemoMode(true)}>
              Load Sample Data
            </button>
          </div>
        </div>
      )}

      {apiError && !demoMode && connection && (
        <div className="banner banner--warn">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <WifiOff size={14} color="var(--warn)" />
            <span>
              API error at <span className="mono">{API_BASE}</span>: {apiError}
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <button type="button" className="btn btn-sm" onClick={() => setConnectOpen(true)}>
              Update Key
            </button>
            <button type="button" className="btn btn-sm" onClick={triggerRefresh}>
              Retry
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => setDemoMode(true)}
            >
              Load Sample Data
            </button>
          </div>
        </div>
      )}

      {demoMode && (
        <div className="banner banner--info">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span>
              Viewing sample data for <strong className="mono">demo_shop</strong>.
            </span>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setDemoMode(false);
              setRefreshNonce((n) => n + 1);
            }}
          >
            Reconnect Live API
          </button>
        </div>
      )}

      {/* Active View */}
      {tab === "overview" && (
        <OverviewView
          projectName={projectName}
          catalog={allCatalog}
          runs={runs}
          latestRunResults={latestRunResults}
          loading={refreshing && allCatalog.length === 0}
          onNavigateTab={setTab}
          onInspectNode={handleInspectNode}
          onInspectRun={handleInspectRun}
          onOpenIngest={() => setIngestOpen(true)}
        />
      )}

      {tab === "catalog" && (
        <CatalogView
          items={filteredCatalog}
          allItems={allCatalog}
          query={query}
          onQueryChange={setQuery}
          typeFilter={typeFilter}
          onTypeFilterChange={setTypeFilter}
          selectedId={effectiveSelectedId}
          onSelectId={handleSelectCatalogNode}
          nodeDetail={nodeDetail}
          nodeRecentRuns={nodeRecentRuns}
          columnLineageStatus={columnLineageStatus}
          columnLineageSummary={columnLineageSummary}
          selectedColumn={selectedColumn}
          onSelectColumn={setSelectedColumn}
          onSelectColumnTarget={handleInspectColumn}
          columnLineageData={columnLineageData}
          loadingColumnLineage={loadingColumnLineage}
          columnLineageError={columnLineageError}
          buildDeepLinkUrl={buildDeepLinkUrl}
          loadingDetail={loadingNodeDetail}
          latestStatusByNode={latestStatusByNode}
          hasBanner={hasBanner}
          onJumpToRun={handleInspectRun}
        />
      )}

      {tab === "lineage" && (
        <Suspense
          fallback={
            <div className="empty-state" style={{ minHeight: "60vh" }}>
              <div style={{ fontWeight: 600, color: "var(--text-primary)" }}>
                Loading lineage workspace...
              </div>
            </div>
          }
        >
          <FullLineageView
            catalog={allCatalog}
            nodeDetailsCache={nodeDetailsCache}
            loadingGraph={loadingGraph}
            latestStatusByNode={latestStatusByNode}
            hasBanner={hasBanner}
            onOpenInCatalog={handleInspectNode}
            onInspectColumn={handleInspectColumn}
            onFocusNode={handleFocusLineageNode}
          />
        </Suspense>
      )}

      {tab === "runs" && (
        <RunsView
          runs={runs}
          selectedRunId={effectiveSelectedRunId}
          onSelectRunId={setSelectedRunId}
          runResults={runResults}
          loadingDetail={loadingRunDetail}
          hasBanner={hasBanner}
          onInspectNode={handleInspectNode}
        />
      )}

      {/* Command Palette */}
      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        catalog={allCatalog}
        runs={runs}
        onNavigateTab={setTab}
        onInspectNode={handleInspectNode}
        onInspectRun={handleInspectRun}
        onOpenIngest={() => setIngestOpen(true)}
      />

      {/* Project API Key Connection Modal */}
      <ConnectModal
        open={connectOpen}
        connection={connection}
        onClose={() => setConnectOpen(false)}
        onConnected={handleConnected}
        onDisconnect={handleDisconnect}
      />

      {/* Artifact Upload Modal */}
      <IngestModal
        open={ingestOpen}
        defaultApiKey={connection?.scope === "read" ? "" : connection?.apiKey}
        onClose={() => setIngestOpen(false)}
        onIngested={() => {
          setDemoMode(false);
          setLineageLoadedKey(null);
          setRefreshNonce((n) => n + 1);
        }}
      />
    </div>
  );
}
