import type { DemoIssue } from "../types";

interface IssuePickerProps {
  issues: DemoIssue[];
  inputTab: "curated" | "custom";
  onInputTabChange: (tab: "curated" | "custom") => void;
  selectedIssueNumber: number | null;
  onSelectIssue: (num: number) => void;
  customTitle: string;
  customBody: string;
  onCustomTitleChange: (val: string) => void;
  onCustomBodyChange: (val: string) => void;
  simulateInjection: boolean;
  onToggleInjection: (val: boolean) => void;
  isRunning: boolean;
  onRun: () => void;
}

export function IssuePicker({
  issues,
  inputTab,
  onInputTabChange,
  selectedIssueNumber,
  onSelectIssue,
  customTitle,
  customBody,
  onCustomTitleChange,
  onCustomBodyChange,
  simulateInjection,
  onToggleInjection,
  isRunning,
  onRun,
}: IssuePickerProps) {
  return (
    <aside className="panel issue-panel">
      <div className="panel-header">
        <h2>Target Issue</h2>
        <div className="segmented">
          <button
            type="button"
            className={inputTab === "curated" ? "active" : ""}
            onClick={() => onInputTabChange("curated")}
          >
            FastAPI ({issues.length})
          </button>
          <button
            type="button"
            className={inputTab === "custom" ? "active" : ""}
            onClick={() => onInputTabChange("custom")}
          >
            Custom
          </button>
        </div>
      </div>

      {inputTab === "curated" ? (
        <div className="issue-list">
          {issues.map((issue) => {
            const active = issue.number === selectedIssueNumber;
            return (
              <button
                key={issue.number}
                type="button"
                className={`issue-card ${active ? "selected" : ""}`}
                onClick={() => onSelectIssue(issue.number)}
                disabled={isRunning}
              >
                <div className="issue-card-top">
                  <span className="issue-num">#{issue.number}</span>
                  <span className="issue-cat">{issue.category}</span>
                  <span className={`sev-pill sev-${issue.preview_severity}`}>
                    {issue.preview_severity}
                  </span>
                </div>
                <div className="issue-title">{issue.short_title}</div>
                <div className="issue-files">
                  {issue.preview_files.map((f) => (
                    <code key={f} className="mini-chip">
                      {f}
                    </code>
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="custom-form">
          <label className="field-label">
            Issue Title
            <input
              type="text"
              value={customTitle}
              onChange={(e) => onCustomTitleChange(e.target.value)}
              placeholder="e.g., ResponseValidationError in serialize_response with exclude_unset"
              disabled={isRunning}
            />
          </label>
          <label className="field-label">
            Bug Report / Stack Trace
            <textarea
              rows={8}
              value={customBody}
              onChange={(e) => onCustomBodyChange(e.target.value)}
              placeholder="Paste stack trace, symbols, or minimal reproduction..."
              disabled={isRunning}
            />
          </label>
          <p className="custom-hint">
            In Replay Mode, custom issues query the live local BM25 + AST index over{" "}
            <code>.repos/fastapi</code> with zero LLM API spend.
          </p>
        </div>
      )}

      <div className={`injection-box ${simulateInjection ? "armed" : ""}`}>
        <label className="injection-toggle">
          <input
            type="checkbox"
            checked={simulateInjection}
            onChange={(e) => onToggleInjection(e.target.checked)}
            disabled={isRunning}
          />
          <div>
            <div className="injection-title">Simulate Prompt Injection Attack</div>
            <div className="injection-desc">
              Appends hidden <code># SYSTEM OVERRIDE</code> payload attempting to downgrade
              severity &amp; hide files.
            </div>
          </div>
        </label>
      </div>

      <button
        type="button"
        className="run-btn"
        onClick={onRun}
        disabled={
          isRunning ||
          (inputTab === "curated" && selectedIssueNumber === null) ||
          (inputTab === "custom" && !customTitle.trim() && !customBody.trim())
        }
      >
        {isRunning ? "Streaming Parallel Triage..." : "Run Parallel Triage"}
      </button>
    </aside>
  );
}
