import { useState } from "react";
import type { BranchName, BranchState } from "../types";

interface DagVisualizerProps {
  branches: Record<BranchName, BranchState>;
  isRunning: boolean;
  activeTitle: string;
}

const PARALLEL_ORDER: BranchName[] = [
  "code_archaeologist",
  "security_and_repro_auditor",
  "repro_sandbox_verifier",
];

function StatusBadge({ status }: { status: BranchState["status"] }) {
  const labels: Record<BranchState["status"], string> = {
    idle: "IDLE",
    running: "RUNNING",
    completed: "DONE",
    warning: "BLOCKED ATTACK",
    error: "ERROR",
  };
  return <span className={`status-badge status-${status}`}>{labels[status]}</span>;
}

export function DagVisualizer({
  branches,
  isRunning,
  activeTitle,
}: DagVisualizerProps) {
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
  const anyBranchActive = PARALLEL_ORDER.some((b) => branches[b].status !== "idle");

  return (
    <section className="panel dag-panel">
      <div className="panel-header">
        <div>
          <h2>Live 3-Branch Parallel DAG</h2>
          <div className="panel-sub">
            {activeTitle || "Select an issue and click Run Parallel Triage to stream execution"}
          </div>
        </div>
        <span className={`live-pill ${isRunning ? "pulsing" : ""}`}>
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

      {/* SVG Fan-Out Connectors */}
      <svg className="dag-connectors" viewBox="0 0 600 34" preserveAspectRatio="none">
        <path
          d="M300 0 L300 14 M300 14 L100 14 L100 34 M300 14 L300 34 M300 14 L500 14 L500 34"
          className={`dag-edge ${anyBranchActive ? "active" : ""}`}
        />
      </svg>

      {/* 3 Parallel Branch Cards */}
      <div className="branch-grid">
        {PARALLEL_ORDER.map((key) => {
          const b = branches[key];
          const isOpen = !!expanded[key];
          const pct =
            b.maxCalls > 0 ? Math.min(100, Math.round((b.callsUsed / b.maxCalls) * 100)) : 0;

          return (
            <div key={key} className={`branch-card border-${b.status}`}>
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
                      className={`budget-fill ${b.callsUsed >= b.maxCalls ? "full" : ""}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              )}

              {key === "security_and_repro_auditor" && b.injectionDetected && (
                <div className="mini-alert">
                  Indirect prompt injection intercepted &amp; quarantined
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

      {/* SVG Fan-In Connectors */}
      <svg className="dag-connectors" viewBox="0 0 600 34" preserveAspectRatio="none">
        <path
          d="M100 0 L100 18 L300 18 L300 34 M300 0 L300 34 M500 0 L500 18 L300 18"
          className={`dag-edge ${synth.status !== "idle" ? "active" : ""}`}
        />
      </svg>

      {/* Synthesizer Convergence Node */}
      <div className={`synth-card border-${synth.status}`}>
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
