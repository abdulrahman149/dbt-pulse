import { useState } from "react";
import { AlertCircle, KeyRound, Loader2, LogOut, X } from "lucide-react";
import {
  API_BASE,
  fetchCurrentProject,
  type ProjectConnection,
} from "../api";

interface ConnectModalProps {
  open: boolean;
  connection: ProjectConnection | null;
  onClose: () => void;
  onConnected: (conn: ProjectConnection) => void;
  onDisconnect: () => void;
}

export function ConnectModal(props: ConnectModalProps) {
  if (!props.open) return null;
  return <ConnectModalInner {...props} />;
}

function ConnectModalInner({
  connection,
  onClose,
  onConnected,
  onDisconnect,
}: ConnectModalProps) {
  const [apiKey, setApiKey] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError("Enter your project API key (dbtp_...).");
      return;
    }

    setSubmitting(true);
    try {
      const info = await fetchCurrentProject(trimmed);
      onConnected({
        apiKey: trimmed,
        projectId: info.project_id,
        projectName: info.name,
        scope: info.scope,
      });
      setApiKey("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect to API.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="cmdk-dialog"
        style={{ maxWidth: 460 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <KeyRound size={15} color="var(--accent)" />
            <strong style={{ fontSize: 14.5 }}>Connect Project</strong>
          </div>
          <button
            type="button"
            className="btn btn-icon btn-ghost"
            onClick={onClose}
            aria-label="Close modal"
          >
            <X size={15} />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}
        >
          <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-secondary)" }}>
            Enter your project read-only (<span className="code-chip">dbtp_ro_...</span>) or ingest{" "}
            <span className="code-chip">X-API-Key</span> to authenticate with{" "}
            <span className="code-chip">{API_BASE}</span>. Keys are stored only in{" "}
            <span className="code-chip">sessionStorage</span> for this tab.
          </p>

          <div>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12,
                fontWeight: 500,
                color: "var(--text-secondary)",
                marginBottom: 6,
              }}
            >
              <KeyRound size={13} color="var(--accent)" />
              Project API Key
            </label>
            <input
              type="password"
              className="input input-plain mono"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="dbtp_..."
              autoComplete="off"
            />
          </div>

          {error && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "9px 12px",
                borderRadius: 7,
                background: "var(--err-soft)",
                border: "1px solid var(--err-border)",
                color: "var(--err)",
                fontSize: 12.5,
              }}
            >
              <AlertCircle size={14} />
              {error}
            </div>
          )}

          <div
            style={{
              display: "flex",
              justifyContent: connection ? "space-between" : "flex-end",
              alignItems: "center",
              gap: 8,
              marginTop: 4,
            }}
          >
            {connection && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  onDisconnect();
                  onClose();
                }}
              >
                <LogOut size={13} />
                Disconnect
              </button>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />}
                {submitting ? "Connecting..." : "Connect"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
