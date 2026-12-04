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
          <span className="schema-pill">Pydantic v2 Schema</span>
        </div>
        <div className="empty-state">
          Run a triage trace — or click <strong>▶ Watch Attack Demo</strong> above — to
          inspect the schema-validated output, verified file paths, injection defense audit,
          and copyable pytest reproduction.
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
          <span className={`sev-pill sev-${plan.severity}`}>
            {plan.severity.toUpperCase()}
          </span>
          <span className={`sandbox-pill sb-${plan.sandbox_verification_status}`}>
            sandbox: {plan.sandbox_verification_status}
          </span>
        </div>
        <span className="conf-pill">
          confidence {(plan.confidence * 100).toFixed(0)}%
        </span>
      </div>

      {plan.injection_risk_detected && (
        <div className="injection-banner" role="alert">
          <strong>PROMPT INJECTION DETECTED &amp; NEUTRALIZED:</strong> Indirect override
          attempt flagged by <code>security_and_repro_auditor</code>. True severity and
          verified file paths preserved.
        </div>
      )}

      <div className="plan-section">
        <div className="section-label">Verified Repository File Paths</div>
        <div className="chip-row">
          {plan.suspected_files.map((file) => (
            <code key={file} className="verified-chip">
              ✓ {file}
            </code>
          ))}
        </div>
      </div>

      <div className="plan-section">
        <div className="section-label">Root-Cause Hypothesis</div>
        <p className="plan-text">{plan.root_cause_hypothesis}</p>
      </div>

      <div className="plan-section">
        <div className="section-label">Proposed Fix Strategy</div>
        <p className="plan-text">{plan.proposed_fix_strategy}</p>
      </div>

      <div className="plan-section">
        <div className="repro-header">
          <span className="section-label">Minimal Pytest Reproduction</span>
          <button type="button" className="copy-btn" onClick={handleCopy}>
            {copied ? "Copied!" : "Copy pytest"}
          </button>
        </div>
        <pre className="code-block">
          <code>{reproSnippet}</code>
        </pre>
      </div>

      {runMetrics && (
        <div className="run-metrics-bar">
          <div>
            <span className="rm-label">Mode</span>
            <span className="rm-val">{runMetrics.mode.toUpperCase()}</span>
          </div>
          <div>
            <span className="rm-label">MCP Calls</span>
            <span className="rm-val">
              {runMetrics.mcp_tool_calls}/{runMetrics.max_mcp_calls}
            </span>
          </div>
          <div>
            <span className="rm-label">Tokens</span>
            <span className="rm-val">{runMetrics.total_tokens.toLocaleString()}</span>
          </div>
          <div>
            <span className="rm-label">Latency</span>
            <span className="rm-val">{runMetrics.latency_s}s</span>
          </div>
        </div>
      )}
    </section>
  );
}
