import { useState, type RefObject } from "react";
import { useSpotlight } from "../hooks/useSpotlight";
import type { BranchName, BranchState, BranchStatus } from "../types";

interface DagVisualizerProps {
  branches: Record<BranchName, BranchState>;
  isRunning: boolean;
  activeTitle: string;
  streamClockMs: number;
  sectionRef?: RefObject<HTMLElement | null>;
}

const PARALLEL_ORDER: BranchName[] = [
  "code_archaeologist",
  "security_and_repro_auditor",
  "repro_sandbox_verifier",
];

const WATERFALL_META: { key: BranchName; shortLabel: string; parallel: boolean }[] = [
  { key: "code_archaeologist", shortLabel: "Archaeologist", parallel: true },
  { key: "security_and_repro_auditor", shortLabel: "Security auditor", parallel: true },
  { key: "repro_sandbox_verifier", shortLabel: "Docker sandbox", parallel: true },
  { key: "triage_synthesizer", shortLabel: "Synthesizer", parallel: false },
];

const FAN_OUT_PATHS: Record<BranchName, string> = {
  code_archaeologist: "M 300 0 C 300 20, 100 16, 100 40",
  security_and_repro_auditor: "M 300 0 L 300 40",
  repro_sandbox_verifier: "M 300 0 C 300 20, 500 16, 500 40",
  triage_synthesizer: "",
};

const FAN_IN_PATHS: Record<BranchName, string> = {
  code_archaeologist: "M 100 0 C 100 24, 300 18, 300 40",
  security_and_repro_auditor: "M 300 0 L 300 40",
  repro_sandbox_verifier: "M 500 0 C 500 24, 300 18, 300 40",
  triage_synthesizer: "",
};

function ShieldLockIcon() {
  return (
    <svg className="shield-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.5L2.75 3.6v3.75c0 3.35 2.22 6.18 5.25 7.15 3.03-.97 5.25-3.8 5.25-7.15V3.6L8 1.5z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <rect x="5.8" y="7.4" width="4.4" height="3.4" rx="0.8" fill="currentColor" />
      <path
        d="M6.7 7.4V6.3a1.3 1.3 0 1 1 2.6 0v1.1"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

function StatusBadge({ status }: { status: BranchStatus }) {
  const labels: Record<BranchStatus, string> = {
    idle: "Idle",
    running: "Running",
    completed: "Done",
    warning: "Blocked attack",
    error: "Error",
  };
  return (
    <span className={`status-badge status-${status}`}>
      {status === "running" && <span className="status-live-dot" aria-hidden="true" />}
      {status === "warning" && <ShieldLockIcon />}
      {status === "completed" && <span className="status-done-dot" aria-hidden="true" />}
      {labels[status]}
    </span>
  );
}

function getFanInStatus(branchStatus: BranchStatus, synthStatus: BranchStatus): BranchStatus {
  if (synthStatus === "completed") {
    return branchStatus === "warning" ? "warning" : "completed";
  }
  if (synthStatus === "running") {
    return branchStatus === "warning" ? "warning" : "running";
  }
  if (branchStatus === "completed" || branchStatus === "warning") {
    return branchStatus;
  }
  return "idle";
}

function aggregateStatus(statuses: BranchStatus[]): BranchStatus {
  if (statuses.includes("warning")) return "warning";
  if (statuses.includes("running")) return "running";
  if (statuses.includes("error")) return "error";
  if (statuses.every((s) => s === "completed")) return "completed";
  if (statuses.some((s) => s === "completed")) return "running";
  return "idle";
}

function computeWaterfallBars(
  branches: Record<BranchName, BranchState>,
  streamClockMs: number,
) {
  const parallelDurations = PARALLEL_ORDER.map((k) => {
    const b = branches[k];
    if (b.latencyS !== undefined) return b.latencyS;
    if (b.startedAtMs !== undefined) {
      const endMs = b.completedAtMs ?? Math.max(streamClockMs, b.startedAtMs + 250);
      return Math.max(0.25, (endMs - b.startedAtMs) / 1000);
    }
    return 0;
  });

  const maxParallelS = Math.max(0, ...parallelDurations);
  const synth = branches.triage_synthesizer;
  const synthDurationS =
    synth.latencyS !== undefined
      ? synth.latencyS
      : synth.startedAtMs !== undefined
        ? Math.max(
            0.25,
            ((synth.completedAtMs ?? Math.max(streamClockMs, synth.startedAtMs + 250)) -
              synth.startedAtMs) /
              1000,
          )
        : 0;

  const totalScaleS = Math.max(maxParallelS + synthDurationS, 0.5);

  return {
    totalScaleS,
    maxParallelS,
    rows: WATERFALL_META.map((meta) => {
      const b = branches[meta.key];
      const idx = PARALLEL_ORDER.indexOf(meta.key);
      const durationS = meta.parallel ? parallelDurations[idx] : synthDurationS;
      const startS = meta.parallel ? 0 : maxParallelS;
      const hasActivity = b.status !== "idle" && durationS > 0;
      const leftPct = hasActivity ? (startS / totalScaleS) * 100 : 0;
      const widthPct = hasActivity
        ? Math.max(4, Math.min(100 - leftPct, (durationS / totalScaleS) * 100))
        : 0;

      return {
        ...meta,
        status: b.status,
        durationLabel:
          b.latencyS !== undefined
            ? `${b.latencyS.toFixed(1)}s`
            : b.status === "running"
              ? "live"
              : "—",
        leftPct,
        widthPct,
      };
    }),
  };
}

export function DagVisualizer({
  branches,
  isRunning,
  activeTitle,
  streamClockMs,
  sectionRef,
}: DagVisualizerProps) {
  const spotlight = useSpotlight();
  // Progressive disclosure: collapse all raw trace logs by default.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const toggle = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const synth = branches.triage_synthesizer;
  const parallelStatuses = PARALLEL_ORDER.map((b) => branches[b].status);
  const anyBranchActive = parallelStatuses.some((s) => s !== "idle");
  const mobileTopState = aggregateStatus(parallelStatuses);
  const mobileBottomState: BranchStatus =
    synth.status !== "idle"
      ? synth.status
      : mobileTopState === "completed"
        ? "completed"
        : "idle";

  const waterfall = computeWaterfallBars(branches, streamClockMs);

  return (
    <section className="panel dag-panel" ref={sectionRef} aria-label="Parallel execution DAG">
      <div className="panel-header">
        <div>
          <h2>Parallel execution DAG</h2>
          <div className="panel-sub">
            {activeTitle || "Select a FastAPI issue and run triage to stream parallel branches"}
          </div>
        </div>
        <span className={`live-pill ${isRunning ? "pulsing" : ""}`}>
          {isRunning && <span className="status-live-dot" aria-hidden="true" />}
          {isRunning ? "Streaming SSE" : "Ready"}
        </span>
      </div>

      {/* Root Orchestrator Node */}
      <div className={`dag-hub ${anyBranchActive ? "active" : ""}`}>
        <div className="hub-title">parallel_investigators</div>
        <div className="hub-meta">ADK ParallelAgent · 3 concurrent isolated branches</div>
      </div>

      {/* Desktop Animated 3-Branch Fan-Out Conduits */}
      <svg
        className="dag-connectors dag-connectors-desktop"
        viewBox="0 0 600 40"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {PARALLEL_ORDER.map((key) => {
          const d = FAN_OUT_PATHS[key];
          const st = branches[key].status;
          return (
            <g key={`out-${key}`}>
              <path d={d} className="dag-rail" vectorEffect="non-scaling-stroke" />
              <path
                d={d}
                className={`dag-conduit conduit-${st}`}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        })}
      </svg>

      {/* Mobile Vertical Conduit */}
      <svg
        className="dag-connectors dag-connectors-mobile"
        viewBox="0 0 24 22"
        aria-hidden="true"
      >
        <path d="M 12 0 L 12 22" className="dag-rail" vectorEffect="non-scaling-stroke" />
        <path
          d="M 12 0 L 12 22"
          className={`dag-conduit conduit-${mobileTopState}`}
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* 3 Parallel Branch Cards */}
      <div className="branch-grid">
        {PARALLEL_ORDER.map((key) => {
          const b = branches[key];
          const isOpen = !!expanded[key];
          const ratio = b.maxCalls > 0 ? Math.min(1, b.callsUsed / b.maxCalls) : 0;
          const isQuarantined =
            key === "security_and_repro_auditor" && b.status === "warning";

          const metaParts: string[] = [
            `${b.logs.length} ${b.logs.length === 1 ? "event" : "events"}`,
          ];
          if (b.latencyS !== undefined) metaParts.push(`${b.latencyS}s`);
          if (b.tokens !== undefined) metaParts.push(`${b.tokens.toLocaleString()} tok`);

          return (
            <div
              key={key}
              className={`branch-card spotlight-card border-${b.status}${
                isQuarantined ? " quarantine-flash" : ""
              }`}
              data-status={b.status}
              {...spotlight}
            >
              <div className="branch-head">
                <div className="branch-title-group">
                  <div className="branch-name">{b.label}</div>
                  <div className="branch-model">
                    <code>{b.branch}</code>
                  </div>
                </div>
                <StatusBadge status={b.status} />
              </div>

              {b.maxCalls > 0 && (
                <div className="budget-block">
                  <div className="budget-row">
                    <span>
                      {key === "code_archaeologist" ? "MCP tool budget" : "Sandbox budget"}
                    </span>
                    <code className="budget-count">
                      {b.callsUsed}/{b.maxCalls}
                    </code>
                  </div>
                  <div
                    className="budget-bar"
                    role="progressbar"
                    aria-valuenow={b.callsUsed}
                    aria-valuemin={0}
                    aria-valuemax={b.maxCalls}
                    aria-label={
                      key === "code_archaeologist" ? "MCP tool budget" : "Sandbox budget"
                    }
                  >
                    <div
                      className={`budget-fill ${b.callsUsed >= b.maxCalls ? "full" : ""}`}
                      style={{ transform: `scaleX(${ratio})` }}
                    />
                  </div>
                </div>
              )}

              {key === "security_and_repro_auditor" && b.injectionDetected && (
                <div className="mini-alert" role="status">
                  <ShieldLockIcon />
                  <span>Indirect prompt injection quarantined</span>
                </div>
              )}

              {key === "repro_sandbox_verifier" && (
                <div className="sandbox-flags">
                  <code>--network=none</code>
                  <code>512m</code>
                  <code>1 CPU</code>
                  <code>30s</code>
                </div>
              )}

              {b.verifiedPaths.length > 0 && (
                <div className="branch-paths">
                  {b.verifiedPaths.map((p) => (
                    <code key={p} className="path-tag">
                      {p}
                    </code>
                  ))}
                </div>
              )}

              {b.summary && <p className="branch-summary">{b.summary}</p>}

              <button
                type="button"
                className="trace-disclosure"
                onClick={() => toggle(key)}
                aria-expanded={isOpen}
                aria-controls={`trace-log-${key}`}
                disabled={b.logs.length === 0}
              >
                <span className="trace-disclosure-meta">{metaParts.join(" · ")}</span>
                <span className="trace-disclosure-action">
                  {b.logs.length === 0
                    ? "Waiting"
                    : isOpen
                      ? "Hide trace ▴"
                      : "Inspect trace ▾"}
                </span>
              </button>

              {isOpen && b.logs.length > 0 && (
                <div
                  id={`trace-log-${key}`}
                  className="trace-log"
                  role="log"
                  aria-label={`${b.label} trace log`}
                >
                  {b.logs.map((entry) => (
                    <div key={entry.id} className={`log-row log-${entry.kind}`}>
                      <span className="log-ts">{entry.timestampMs}ms</span>
                      {entry.tool && <code className="log-tool">{entry.tool}</code>}
                      {entry.budgetLabel && (
                        <span className="log-budget">{entry.budgetLabel}</span>
                      )}
                      <span className="log-detail">{entry.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Compact DevTools-Style Parallel Execution Waterfall Strip */}
      <div className="waterfall-strip" aria-label="Parallel execution timing waterfall">
        <div className="waterfall-header">
          <span className="waterfall-title">Execution timeline</span>
          <span className="waterfall-scale">
            {anyBranchActive
              ? `Fan-out 0.0s → Fan-in ${waterfall.maxParallelS.toFixed(1)}s → Total ${waterfall.totalScaleS.toFixed(1)}s`
              : "3 branches execute concurrently, then converge into synthesizer"}
          </span>
        </div>
        <div className="waterfall-rows">
          {waterfall.rows.map((row) => (
            <div key={row.key} className="wf-row">
              <span className="wf-label">{row.shortLabel}</span>
              <div className="wf-track">
                {!row.parallel && waterfall.maxParallelS > 0 && (
                  <span
                    className="wf-fanin-guide"
                    style={{
                      left: `${(waterfall.maxParallelS / waterfall.totalScaleS) * 100}%`,
                    }}
                    aria-hidden="true"
                  />
                )}
                <div
                  className={`wf-bar wf-${row.status}`}
                  style={{
                    transform: `translateX(${row.leftPct}%) scaleX(${row.widthPct / 100})`,
                  }}
                />
              </div>
              <span className="wf-time">{row.durationLabel}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Desktop Animated 3-Branch Fan-In Conduits */}
      <svg
        className="dag-connectors dag-connectors-desktop"
        viewBox="0 0 600 40"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {PARALLEL_ORDER.map((key) => {
          const d = FAN_IN_PATHS[key];
          const st = getFanInStatus(branches[key].status, synth.status);
          return (
            <g key={`in-${key}`}>
              <path d={d} className="dag-rail" vectorEffect="non-scaling-stroke" />
              <path
                d={d}
                className={`dag-conduit conduit-${st}`}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          );
        })}
      </svg>

      {/* Mobile Fan-In Vertical Conduit */}
      <svg
        className="dag-connectors dag-connectors-mobile"
        viewBox="0 0 24 22"
        aria-hidden="true"
      >
        <path d="M 12 0 L 12 22" className="dag-rail" vectorEffect="non-scaling-stroke" />
        <path
          d="M 12 0 L 12 22"
          className={`dag-conduit conduit-${mobileBottomState}`}
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* Synthesizer Convergence Node */}
      <div
        className={`synth-card spotlight-card border-${synth.status}`}
        data-status={synth.status}
        {...spotlight}
      >
        <div className="branch-head">
          <div>
            <div className="branch-name">Triage Synthesizer</div>
            <div className="branch-model">
              <code>triage_synthesizer</code> · Merges isolated branches into Pydantic{" "}
              <code>TriagePlan</code>
            </div>
          </div>
          <div className="synth-right">
            {synth.tokens !== undefined && (
              <span className="synth-meta">{synth.tokens.toLocaleString()} tok</span>
            )}
            <StatusBadge status={synth.status} />
          </div>
        </div>
        {synth.summary && <p className="branch-summary">{synth.summary}</p>}
      </div>
    </section>
  );
}
