import { useState, type RefObject } from "react";
import { useSpotlight } from "../hooks/useSpotlight";
import type { BranchName, BranchState, BranchStatus } from "../types";

interface DagVisualizerProps {
  branches: Record<BranchName, BranchState>;
  isRunning: boolean;
  activeTitle: string;
  sectionRef?: RefObject<HTMLElement | null>;
}

const PARALLEL_ORDER: BranchName[] = [
  "code_archaeologist",
  "security_and_repro_auditor",
  "repro_sandbox_verifier",
];

const FAN_OUT_PATHS: Record<BranchName, string> = {
  code_archaeologist: "M 300 0 C 300 22, 100 18, 100 44",
  security_and_repro_auditor: "M 300 0 L 300 44",
  repro_sandbox_verifier: "M 300 0 C 300 22, 500 18, 500 44",
  triage_synthesizer: "",
};

const FAN_IN_PATHS: Record<BranchName, string> = {
  code_archaeologist: "M 100 0 C 100 26, 300 20, 300 44",
  security_and_repro_auditor: "M 300 0 L 300 44",
  repro_sandbox_verifier: "M 500 0 C 500 26, 300 20, 300 44",
  triage_synthesizer: "",
};

function ShieldLockIcon() {
  return (
    <svg
      className="shield-icon"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M8 1.5L2.75 3.6v3.75c0 3.35 2.22 6.18 5.25 7.15 3.03-.97 5.25-3.8 5.25-7.15V3.6L8 1.5z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <rect
        x="5.8"
        y="7.4"
        width="4.4"
        height="3.4"
        rx="0.8"
        fill="currentColor"
      />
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
    idle: "IDLE",
    running: "RUNNING",
    completed: "DONE",
    warning: "BLOCKED ATTACK",
    error: "ERROR",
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

export function DagVisualizer({
  branches,
  isRunning,
  activeTitle,
  sectionRef,
}: DagVisualizerProps) {
  const spotlight = useSpotlight();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    code_archaeologist: true,
    security_and_repro_auditor: true,
    repro_sandbox_verifier: true,
    triage_synthesizer: false,
  });

  const toggle = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const synth = branches.triage_synthesizer;
  const parallelStatuses = PARALLEL_ORDER.map((b) => branches[b].status);
  const anyBranchActive = parallelStatuses.some((s) => s !== "idle");
  const mobileTopState = aggregateStatus(parallelStatuses);
  const mobileBottomState: BranchStatus =
    synth.status !== "idle" ? synth.status : mobileTopState === "completed" ? "completed" : "idle";

  return (
    <section className="panel dag-panel" ref={sectionRef}>
      <div className="panel-header">
        <div>
          <h2>Live 3-Branch Parallel DAG</h2>
          <div className="panel-sub">
            {activeTitle || "Select an issue and click Run Parallel Triage to stream execution"}
          </div>
        </div>
        <span className={`live-pill ${isRunning ? "pulsing" : ""}`}>
          {isRunning && <span className="status-live-dot" aria-hidden="true" />}
          {isRunning ? "SSE STREAMING" : "READY"}
        </span>
      </div>

      {/* Root Orchestrator Node */}
      <div className={`dag-hub ${anyBranchActive ? "active" : ""}`}>
        <div className="hub-title">parallel_investigators</div>
        <div className="hub-meta">
          Google ADK ParallelAgent · Fan-out to 3 isolated sub-agents
        </div>
      </div>

      {/* Desktop Animated 3-Branch Fan-Out Conduits */}
      <svg
        className="dag-connectors dag-connectors-desktop"
        viewBox="0 0 600 44"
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

      {/* Mobile Single Vertical Conduit */}
      <svg
        className="dag-connectors dag-connectors-mobile"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M 12 0 L 12 24" className="dag-rail" vectorEffect="non-scaling-stroke" />
        <path
          d="M 12 0 L 12 24"
          className={`dag-conduit conduit-${mobileTopState}`}
          vectorEffect="non-scaling-stroke"
        />
      </svg>

      {/* 3 Parallel Branch Cards */}
      <div className="branch-grid">
        {PARALLEL_ORDER.map((key) => {
          const b = branches[key];
          const isOpen = !!expanded[key];
          const pct =
            b.maxCalls > 0 ? Math.min(100, Math.round((b.callsUsed / b.maxCalls) * 100)) : 0;
          const isQuarantined =
            key === "security_and_repro_auditor" && b.status === "warning";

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
                <div>
                  <div className="branch-name">{b.label}</div>
                  <div className="branch-model">
                    <code>{b.branch}</code> · {b.model}
                  </div>
                </div>
                <StatusBadge status={b.status} />
              </div>

              {b.maxCalls > 0 && (
                <div className="budget-block">
                  <div className="budget-row">
                    <span>
                      {key === "code_archaeologist" ? "MCP Tool Budget" : "Sandbox Budget"}
                    </span>
                    <code className="budget-count">
                      {b.callsUsed}/{b.maxCalls}
                    </code>
                  </div>
                  <div className="budget-bar">
                    <div
                      className={`budget-fill ${b.callsUsed >= b.maxCalls ? "full" : ""} ${
                        b.status === "running" ? "active" : ""
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              )}

              {key === "security_and_repro_auditor" && b.injectionDetected && (
                <div className="mini-alert" role="status">
                  <ShieldLockIcon />
                  <span>Indirect prompt injection intercepted &amp; quarantined</span>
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

              <div className="branch-footer">
                <div className="branch-stats">
                  {b.latencyS !== undefined && <span>{b.latencyS}s</span>}
                  {b.tokens !== undefined && <span>{b.tokens.toLocaleString()} tok</span>}
                </div>
                <button
                  type="button"
                  className="trace-toggle"
                  onClick={() => toggle(key)}
                >
                  {isOpen ? "Hide" : "Show"} Trace ({b.logs.length})
                </button>
              </div>

              {isOpen && b.logs.length > 0 && (
                <div className="trace-log">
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

      {/* Desktop Animated 3-Branch Fan-In Conduits */}
      <svg
        className="dag-connectors dag-connectors-desktop"
        viewBox="0 0 600 44"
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

      {/* Mobile Single Vertical Fan-In Conduit */}
      <svg
        className="dag-connectors dag-connectors-mobile"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path d="M 12 0 L 12 24" className="dag-rail" vectorEffect="non-scaling-stroke" />
        <path
          d="M 12 0 L 12 24"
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
            <div className="branch-name">triage_synthesizer</div>
            <div className="branch-model">
              Merges 3 isolated branch contexts → strict Pydantic <code>TriagePlan</code>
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
