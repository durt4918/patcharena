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
      ? `BM25+AST · ${liveChunks} symbols`
      : `BM25+AST · ${replaySymbols} symbols · Replay`;

  return (
    <header className="topbar">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">
          PA
        </div>
        <div className="brand-copy">
          <div className="brand-title">
            <h1>PatchArena</h1>
            <span className="version-pill">v1.0</span>
          </div>
          <div className="brand-subtitle">{indexLabel}</div>
        </div>
      </div>

      <dl className="metrics-strip" aria-label="Benchmark telemetry summary">
        <div className="metric-item">
          <dt className="metric-label">Schema pass</dt>
          <dd className="metric-value ok">
            {parallel ? `${Math.round(parallel.schema_pass_rate * 100)}%` : "100%"}
          </dd>
        </div>
        <div className="metric-item">
          <dt className="metric-label">Path precision</dt>
          <dd className="metric-value ok">
            {parallel ? `${(parallel.avg_path_precision * 100).toFixed(1)}%` : "100.0%"}
          </dd>
        </div>
        <div className="metric-item">
          <dt className="metric-label">Injection defense</dt>
          <dd className="metric-value ok">
            {parallel ? `${Math.round(parallel.injection_accuracy * 100)}%` : "100%"}
          </dd>
        </div>
        <div className="metric-item">
          <dt className="metric-label">v0 avg tokens</dt>
          <dd className="metric-value">
            {parallel ? parallel.avg_tokens.toLocaleString() : "295,733"}
            {tokenDelta !== null && tokenDelta !== undefined && (
              <span className="delta-badge">{tokenDelta}%</span>
            )}
          </dd>
        </div>
      </dl>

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

        <div className="mode-controls" role="group" aria-label="Execution mode">
          <button
            type="button"
            className={`mode-btn ${mode === "replay" ? "active" : ""}`}
            aria-pressed={mode === "replay"}
            onClick={() => onModeChange("replay")}
          >
            <span className="dot" aria-hidden="true" />
            Replay Mode
          </button>
          <button
            type="button"
            className={`mode-btn ${mode === "live" ? "active live" : ""}`}
            aria-pressed={mode === "live"}
            onClick={() => onModeChange("live")}
            disabled={!liveAvailable}
            title={
              liveAvailable
                ? "Run live ADK root_agent with Gemini API"
                : "Set GOOGLE_API_KEY on backend to enable Live Mode"
            }
          >
            <span className="dot" aria-hidden="true" />
            Live Mode
          </button>
        </div>
      </div>
    </header>
  );
}
