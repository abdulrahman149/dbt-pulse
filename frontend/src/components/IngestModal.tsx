import { useState } from "react";
import { AlertCircle, CheckCircle2, FileJson, KeyRound, Loader2, Upload, X } from "lucide-react";
import { ingestArtifacts, type IngestResponse } from "../api";

interface IngestModalProps {
  open: boolean;
  defaultApiKey?: string;
  onClose: () => void;
  onIngested: () => void;
}

export function IngestModal(props: IngestModalProps) {
  if (!props.open) return null;
  return <IngestModalInner {...props} />;
}

function IngestModalInner({
  defaultApiKey = "",
  onClose,
  onIngested,
}: IngestModalProps) {
  const [apiKeyInput, setApiKeyInput] = useState<string | null>(null);
  const [manifestFile, setManifestFile] = useState<File | null>(null);
  const [runResultsFile, setRunResultsFile] = useState<File | null>(null);
  const [catalogFile, setCatalogFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<IngestResponse | null>(null);

  const apiKey = apiKeyInput ?? defaultApiKey;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);

    if (!apiKey.trim()) {
      setError("Enter your project X-API-Key (dbtp_...).");
      return;
    }
    if (!manifestFile && !runResultsFile) {
      setError("Attach at least manifest.json or run_results.json.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await ingestArtifacts({
        apiKey: apiKey.trim(),
        manifest: manifestFile,
        runResults: runResultsFile,
        catalog: catalogFile,
      });
      setResult(res);
      onIngested();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="cmdk-dialog"
        style={{ maxWidth: 500 }}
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
            <Upload size={15} color="var(--accent)" />
            <strong style={{ fontSize: 14.5 }}>Upload dbt Artifacts</strong>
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
            Pick files from your dbt <span className="code-chip">target/</span> directory (JSON or{" "}
            <span className="code-chip">.json.gz</span>).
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
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="dbtp_..."
              autoComplete="off"
            />
          </div>

          <div style={{ display: "grid", gap: 9 }}>
            {[
              {
                label: "manifest.json",
                hint: "Models, sources, lineage & compiled SQL",
                file: manifestFile,
                setFile: setManifestFile,
              },
              {
                label: "run_results.json",
                hint: "Run timings, statuses & error messages",
                file: runResultsFile,
                setFile: setRunResultsFile,
              },
              {
                label: "catalog.json (optional)",
                hint: "Warehouse column types",
                file: catalogFile,
                setFile: setCatalogFile,
              },
            ].map((slot) => (
              <label
                key={slot.label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: `1px dashed ${slot.file ? "var(--accent)" : "var(--border-default)"}`,
                  background: slot.file ? "var(--accent-soft)" : "var(--bg-canvas)",
                  cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <FileJson
                    size={15}
                    color={slot.file ? "var(--accent)" : "var(--text-muted)"}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text-primary)" }}>
                      {slot.file ? slot.file.name : slot.label}
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{slot.hint}</div>
                  </div>
                </div>
                <span className="btn btn-sm">Choose</span>
                <input
                  type="file"
                  accept=".json,.gz"
                  style={{ display: "none" }}
                  onChange={(e) => slot.setFile(e.target.files?.[0] || null)}
                />
              </label>
            ))}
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

          {result && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "9px 12px",
                borderRadius: 7,
                background: "var(--ok-soft)",
                border: "1px solid var(--ok-border)",
                color: "var(--ok)",
                fontSize: 12.5,
              }}
            >
              <CheckCircle2 size={14} />
              Synced {result.nodes_upserted} nodes
              {typeof result.column_lineage_edges === "number"
                ? `, ${result.column_lineage_edges} column edges`
                : ""}
              , and {result.results_inserted} run results.
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
              {submitting ? "Uploading..." : "Upload"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
