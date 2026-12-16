import { useMemo, useState } from "react";
import { Check, Code2, Copy, WrapText } from "lucide-react";
import { tokenizeSqlLine } from "../utils/format";

interface SqlViewerProps {
  code: string;
  title?: string;
}

export function SqlViewer({ code, title = "Compiled SQL" }: SqlViewerProps) {
  const [copied, setCopied] = useState(false);
  const [wrap, setWrap] = useState(false);

  const lines = useMemo(() => {
    const rawLines = code.replace(/\r\n/g, "\n").split("\n");
    return rawLines.map((line) => tokenizeSqlLine(line));
  }, [code]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API may be unavailable
    }
  };

  return (
    <div className="sql-box">
      <div className="sql-toolbar">
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Code2 size={14} color="var(--accent)" />
          <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>{title}</span>
          <span className="mono" style={{ fontSize: 11, color: "var(--text-muted)" }}>
            {lines.length} {lines.length === 1 ? "line" : "lines"}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => setWrap((w) => !w)}
            style={{ color: wrap ? "var(--accent)" : undefined }}
            title="Toggle line wrap"
          >
            <WrapText size={13} />
            {wrap ? "Wrapped" : "Wrap"}
          </button>
          <button type="button" className="btn btn-sm" onClick={handleCopy}>
            {copied ? <Check size={13} color="var(--ok)" /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      <div className="sql-scroll">
        {lines.map((tokens, idx) => (
          <div key={idx} className="sql-line">
            <span className="sql-ln">{idx + 1}</span>
            <span className={wrap ? "sql-code sql-code--wrap" : "sql-code"}>
              {tokens.length === 0
                ? " "
                : tokens.map((tok, tIdx) => (
                    <span key={tIdx} className={`tok-${tok.kind}`}>
                      {tok.value}
                    </span>
                  ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
