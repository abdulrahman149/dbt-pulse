import { useState } from "react";
import type { RunSummary } from "../api";
import { formatDuration, formatRelativeTime, getStatusMeta } from "../utils/format";

interface HealthRingProps {
  percentage: number;
  size?: number;
  strokeWidth?: number;
  color?: string;
  label?: string;
}

export function HealthRing({
  percentage,
  size = 58,
  strokeWidth = 5,
  color,
  label,
}: HealthRingProps) {
  const clamped = Math.max(0, Math.min(100, Math.round(percentage)));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  const resolvedColor =
    color ||
    (clamped >= 90 ? "var(--ok)" : clamped >= 65 ? "var(--warn)" : "var(--err)");

  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: "rotate(-90deg)" }}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--bg-surface-3)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={resolvedColor}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          strokeLinecap="round"
          style={{
            transition: "stroke-dashoffset 0.45s cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        />
      </svg>
      <div
        style={{
          position: "absolute",
          inset: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        <span
          className="mono"
          style={{
            fontSize: size >= 58 ? 13 : 11,
            fontWeight: 600,
            color: "var(--text-primary)",
            lineHeight: 1,
          }}
        >
          {clamped}%
        </span>
        {label && (
          <span style={{ fontSize: 9, color: "var(--text-muted)", marginTop: 2 }}>{label}</span>
        )}
      </div>
    </div>
  );
}

interface DurationSparklineProps {
  values: number[];
  width?: number;
  height?: number;
  color?: string;
}

export function DurationSparkline({
  values,
  width = 110,
  height = 36,
  color = "var(--accent)",
}: DurationSparklineProps) {
  if (values.length < 2) {
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <line
          x1="4"
          y1={height / 2}
          x2={width - 4}
          y2={height / 2}
          stroke="var(--border-default)"
          strokeDasharray="3 3"
          strokeWidth="1.5"
        />
      </svg>
    );
  }

  const max = Math.max(...values, 0.1);
  const min = Math.min(...values, 0);
  const range = Math.max(max - min, 0.1);
  const pad = 4;

  const points = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / range) * (height - pad * 2);
    return { x, y };
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");

  const last = points[points.length - 1];

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ overflow: "visible" }}>
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={last.x}
        cy={last.y}
        r="3"
        fill={color}
        stroke="var(--bg-surface)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

interface RunTimelineChartProps {
  runs: RunSummary[];
  onSelectRun: (runId: string) => void;
}

export function RunTimelineChart({ runs, onSelectRun }: RunTimelineChartProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const chronological = [...runs].slice(0, 14).reverse();
  if (chronological.length === 0) {
    return (
      <div className="empty-state" style={{ padding: "24px 16px" }}>
        <span style={{ fontSize: 13 }}>
          No runs recorded yet. Upload a <span className="code-chip">run_results.json</span> file to track build times.
        </span>
      </div>
    );
  }

  const maxTime = Math.max(...chronological.map((r) => r.elapsed_time || 0.2), 0.5);
  const hovered =
    chronological.find((r) => r.id === hoveredId) ||
    chronological[chronological.length - 1];

  return (
    <div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 14,
          padding: "7px 11px",
          borderRadius: 7,
          background: "var(--bg-surface-2)",
          border: "1px solid var(--border-subtle)",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
          <span
            className="status-dot"
            style={{ background: getStatusMeta(hovered.status).color }}
          />
          <strong style={{ color: "var(--text-primary)" }}>
            dbt {hovered.command || "run"}
          </strong>
          <span
            className="mono"
            style={{
              color: "var(--text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {hovered.invocation_id}
          </span>
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexShrink: 0,
            color: "var(--text-secondary)",
          }}
        >
          <span className="mono" style={{ color: "var(--text-primary)", fontWeight: 600 }}>
            {formatDuration(hovered.elapsed_time)}
          </span>
          <span>
            {hovered.passed_nodes ?? Math.max(0, hovered.total_nodes - hovered.failed_nodes)}/
            {hovered.total_nodes} passed
          </span>
          <span style={{ color: "var(--text-muted)" }}>
            {formatRelativeTime(hovered.generated_at)}
          </span>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${chronological.length}, minmax(0, 1fr))`,
          gap: 8,
          height: 118,
          alignItems: "end",
          padding: "8px 4px 0",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        {chronological.map((run) => {
          const meta = getStatusMeta(run.status);
          const pct = Math.max(14, Math.round(((run.elapsed_time || 0.2) / maxTime) * 100));
          const isHovered = hovered?.id === run.id;

          return (
            <button
              key={run.id}
              type="button"
              onMouseEnter={() => setHoveredId(run.id)}
              onFocus={() => setHoveredId(run.id)}
              onClick={() => onSelectRun(run.id)}
              title={`dbt ${run.command || "run"} · ${formatDuration(run.elapsed_time)} · ${meta.label}`}
              style={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
                justifyContent: "flex-end",
                alignItems: "center",
                gap: 5,
                background: "transparent",
                border: "none",
                padding: 0,
                cursor: "pointer",
              }}
            >
              <span
                className="mono"
                style={{
                  fontSize: 10,
                  color: isHovered ? "var(--text-primary)" : "var(--text-muted)",
                  transition: "color 0.14s ease",
                }}
              >
                {run.elapsed_time ? `${run.elapsed_time.toFixed(1)}s` : "—"}
              </span>
              <div
                style={{
                  width: "100%",
                  maxWidth: 38,
                  height: `${pct}%`,
                  borderRadius: "4px 4px 0 0",
                  background: meta.color,
                  opacity: isHovered ? 1 : 0.65,
                  transition: "opacity 0.14s ease",
                }}
              />
            </button>
          );
        })}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          marginTop: 7,
          fontSize: 11,
          color: "var(--text-muted)",
        }}
      >
        <span>{formatRelativeTime(chronological[0].generated_at)}</span>
        <span>Click a bar to open run details</span>
        <span>{formatRelativeTime(chronological[chronological.length - 1].generated_at)}</span>
      </div>
    </div>
  );
}

interface ExecutionBarProps {
  value: number;
  max: number;
  color: string;
}

export function ExecutionBar({ value, max, color }: ExecutionBarProps) {
  const pct = max > 0 ? Math.max(4, Math.min(100, (value / max) * 100)) : 4;
  return (
    <div
      style={{
        width: "100%",
        height: 5,
        borderRadius: 99,
        background: "var(--bg-surface-3)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          width: `${pct}%`,
          height: "100%",
          borderRadius: 99,
          background: color,
          transition: "width 0.28s ease",
        }}
      />
    </div>
  );
}
