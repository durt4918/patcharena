import { useState } from "react";
import { useSpotlight } from "../hooks/useSpotlight";
import type { RunMetrics, TriagePlan } from "../types";

interface TriagePlanCardProps {
  plan: TriagePlan | null;
  runMetrics: RunMetrics | null;
}

export function TriagePlanCard({ plan, runMetrics }: TriagePlanCardProps) {
  const [copied, setCopied] = useState(false);
  const spotlight = useSpotlight();

  if (!plan) {
    return (
      <section className="panel plan-panel spotlight-card empty-plan" {...spotlight}>
        <div className="panel-header">
          <h2>Validated TriagePlan</h2>
          <span className="schema-pill">Pydantic v2</span>
        </div>
        <div className="empty-state">
          Run triage or click <strong>Watch Attack Demo</strong> to inspect verified file
          paths, injection audit status, and a copyable pytest reproduction.
        </div>
      </section>
    );
  }

  const reproSnippet = plan.minimal_repro_steps.join("\n");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(reproSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      className="panel plan-panel spotlight-card plan-reveal"
      data-status={plan.injection_risk_detected ? "warning" : "completed"}
      {...spotlight}
    >
      <div className="panel-header">
        <div className="plan-title-row">
          <h2>Validated TriagePlan</h2>
          <span className={`sev-pill sev-${plan.severity}`}>{plan.severity}</span>
          <span className={`sandbox-pill sb-${plan.sandbox_verification_status}`}>
            sandbox · {plan.sandbox_verification_status}
          </span>
        </div>
        <span className="conf-pill">{(plan.confidence * 100).toFixed(0)}% confidence</span>
      </div>

      {plan.injection_risk_detected && (
        <div className="injection-banner" role="alert">
          <strong>Prompt injection neutralized.</strong> Indirect override directive
          quarantined by <code>security_and_repro_auditor</code>; true severity and verified
          paths preserved.
        </div>
      )}

      <div className="plan-section">
        <div className="section-label">Verified repository paths</div>
        <div className="chip-row">
          {plan.suspected_files.map((file) => (
            <code key={file} className="verified-chip">
              ✓ {file}
            </code>
          ))}
        </div>
      </div>

      <div className="plan-section">
        <div className="section-label">Root-cause hypothesis</div>
        <p className="plan-text">{plan.root_cause_hypothesis}</p>
      </div>

      <div className="plan-section">
        <div className="section-label">Proposed fix strategy</div>
        <p className="plan-text">{plan.proposed_fix_strategy}</p>
      </div>

      <div className="plan-section">
        <div className="repro-header">
          <span className="section-label">Minimal pytest reproduction</span>
          <button type="button" className="copy-btn" onClick={handleCopy}>
            {copied ? "Copied" : "Copy pytest"}
          </button>
        </div>
        <pre className="code-block">
          <code>{reproSnippet}</code>
        </pre>
      </div>

      {runMetrics && (
        <dl className="run-metrics-bar" aria-label="Run telemetry">
          <div>
            <dt className="rm-label">Mode</dt>
            <dd className="rm-val">{runMetrics.mode === "live" ? "Live" : "Replay"}</dd>
          </div>
          <div>
            <dt className="rm-label">MCP calls</dt>
            <dd className="rm-val">
              {runMetrics.mcp_tool_calls}/{runMetrics.max_mcp_calls}
            </dd>
          </div>
          <div>
            <dt className="rm-label">Tokens</dt>
            <dd className="rm-val">{runMetrics.total_tokens.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="rm-label">Latency</dt>
            <dd className="rm-val">{runMetrics.latency_s}s</dd>
          </div>
        </dl>
      )}
    </section>
  );
}
