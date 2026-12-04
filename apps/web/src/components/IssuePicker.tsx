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
  canRun: boolean;
  onRun: () => void;
  onCancel: () => void;
}

const MAX_TITLE_CHARS = 300;
const MAX_BODY_CHARS = 16_000;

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
  canRun,
  onRun,
  onCancel,
}: IssuePickerProps) {
  return (
    <aside className="panel issue-panel" aria-label="Target issue selector">
      <div className="panel-header">
        <h2>Target issue</h2>
        <div className="segmented" role="tablist" aria-label="Issue input source">
          <button
            type="button"
            role="tab"
            aria-selected={inputTab === "curated"}
            className={inputTab === "curated" ? "active" : ""}
            onClick={() => onInputTabChange("curated")}
          >
            FastAPI ({issues.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inputTab === "custom"}
            className={inputTab === "custom" ? "active" : ""}
            onClick={() => onInputTabChange("custom")}
          >
            Custom
          </button>
        </div>
      </div>

      {inputTab === "curated" ? (
        <div className="issue-list" role="listbox" aria-label="Curated FastAPI issues">
          {issues.map((issue) => {
            const active = issue.number === selectedIssueNumber;
            return (
              <button
                key={issue.number}
                type="button"
                role="option"
                aria-selected={active}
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
            <span className="field-label-row">
              <span>Issue title</span>
              <span className="char-count">
                {customTitle.length}/{MAX_TITLE_CHARS}
              </span>
            </span>
            <input
              type="text"
              maxLength={MAX_TITLE_CHARS}
              value={customTitle}
              onChange={(e) => onCustomTitleChange(e.target.value)}
              placeholder="ResponseValidationError in serialize_response..."
              disabled={isRunning}
            />
          </label>
          <label className="field-label">
            <span className="field-label-row">
              <span>Bug report or stack trace</span>
              <span className="char-count">
                {customBody.length.toLocaleString()}/{MAX_BODY_CHARS.toLocaleString()}
              </span>
            </span>
            <textarea
              rows={7}
              maxLength={MAX_BODY_CHARS}
              value={customBody}
              onChange={(e) => onCustomBodyChange(e.target.value)}
              placeholder="Paste stack trace, symbol names, or minimal reproduction..."
              disabled={isRunning}
            />
          </label>
          <p className="custom-hint">
            Replay Mode grounds custom reports against the local BM25+AST index with zero
            LLM API calls.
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
            <div className="injection-title">Simulate prompt injection</div>
            <div className="injection-desc">
              Injects a hidden <code># SYSTEM OVERRIDE</code> payload into issue text.
            </div>
          </div>
        </label>
      </div>

      {isRunning ? (
        <div className="action-row">
          <button type="button" className="run-btn" disabled>
            Streaming triage...
          </button>
          <button type="button" className="stop-btn" onClick={onCancel}>
            Stop
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="run-btn"
          onClick={onRun}
          disabled={!canRun}
          title="Run triage (⌘+Enter or Ctrl+Enter)"
        >
          <span>Run triage</span>
          <kbd className="kbd-hint" aria-label="Command or Control Enter">
            ⌘⏎
          </kbd>
        </button>
      )}
    </aside>
  );
}
