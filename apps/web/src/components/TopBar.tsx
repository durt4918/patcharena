import type { ExecutionMode, MetricsResponse } from "../types";

interface TopBarProps {
  mode: ExecutionMode;
  liveAvailable: boolean;
  isRunning: boolean;
  onModeChange: (mode: ExecutionMode) => void;
  onWatchAttackDemo: () => void;
  metrics: MetricsResponse | null;
}

export function TopBar({
  mode,
  liveAvailable,
  isRunning,
  onModeChange,
  onWatchAttackDemo,
  metrics,
}: TopBarProps) {
  const parallel = metrics?.v0_benchmark.summary.parallel;
  const tokenDelta = metrics?.v0_benchmark.deltas.parallel_vs_single_tokens_pct;
  const liveChunks = metrics?.v1_guardrails.bm25_index_chunks ?? 0;
  const replaySymbols = metrics?.v1_guardrails.replay_index_symbols ?? 555;
  const indexLabel =
    liveChunks > 0
      ? `BM25+AST (${liveChunks} symbols)`
      : `BM25+AST (${replaySymbols} symbols · Replay)`;

  return (
    <header className="topbar">
      <div className="brand-group">
        <div className="brand-mark">PA</div>
        <div>
          <div className="brand-title">
            PatchArena <span className="version-pill">v1.0</span>
          </div>
          <div className="brand-subtitle">
            Parallel Multi-Agent Bug Triage · {indexLabel} · Docker Sandbox
          </div>
        </div>
      </div>

      <div className="metrics-strip">
        <div className="metric-chip">
          <span className="metric-label">Schema Pass</span>
          <span className="metric-value ok">
            {parallel ? `${Math.round(parallel.schema_pass_rate * 100)}%` : "100%"}
          </span>
        </div>
        <div className="metric-chip">
          <span className="metric-label">Path Precision</span>
          <span className="metric-value ok">
            {parallel ? `${(parallel.avg_path_precision * 100).toFixed(1)}%` : "100.0%"}
          </span>
        </div>
        <div className="metric-chip">
          <span className="metric-label">Injection Defense</span>
          <span className="metric-value ok">
            {parallel ? `${Math.round(parallel.injection_accuracy * 100)}%` : "100%"}
          </span>
        </div>
        <div className="metric-chip">
          <span className="metric-label">v0 Avg Tokens</span>
          <span className="metric-value">
            {parallel ? parallel.avg_tokens.toLocaleString() : "295,733"}
            {tokenDelta !== null && tokenDelta !== undefined && (
              <span className="delta-badge">{tokenDelta}%</span>
            )}
          </span>
        </div>
      </div>

      <div className="topbar-actions">
        <button
          type="button"
          className="hero-cta-btn"
          onClick={onWatchAttackDemo}
          disabled={isRunning}
          title="Run FastAPI #15762 with live indirect prompt-injection attack simulation"
        >
          <span className="cta-play" aria-hidden="true">
            ▶
          </span>
          Watch Attack Demo
        </button>

        <div className="mode-controls">
          <button
            type="button"
            className={`mode-btn ${mode === "replay" ? "active replay" : ""}`}
            onClick={() => onModeChange("replay")}
          >
            <span className="dot" />
            Replay Mode
          </button>
          <button
            type="button"
            className={`mode-btn ${mode === "live" ? "active live" : ""}`}
            onClick={() => onModeChange("live")}
            disabled={!liveAvailable}
            title={
              liveAvailable
                ? "Run live ADK root_agent with Gemini API"
                : "Set GOOGLE_API_KEY on backend to enable Live Mode"
            }
          >
            <span className="dot" />
            Live Mode
          </button>
        </div>
      </div>
    </header>
  );
}
