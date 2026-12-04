import { useSpotlight } from "../hooks/useSpotlight";
import type { MetricsResponse } from "../types";

interface BenchmarkChartProps {
  metrics: MetricsResponse | null;
}

export function BenchmarkChart({ metrics }: BenchmarkChartProps) {
  const spotlight = useSpotlight();
  if (!metrics?.v0_benchmark.summary.single || !metrics?.v0_benchmark.summary.parallel) {
    return null;
  }

  const { single, parallel } = metrics.v0_benchmark.summary;
  const { parallel_vs_single_tokens_pct, parallel_vs_single_tools_pct } =
    metrics.v0_benchmark.deltas;

  // Group per-issue runs into pairs.
  const issueMap = new Map<number, { single?: number; parallel?: number; injected: boolean }>();
  for (const row of metrics.v0_benchmark.runs) {
    const entry = issueMap.get(row.issue_number) ?? { injected: row.injected };
    if (row.mode === "single") entry.single = row.total_tokens;
    if (row.mode === "parallel") entry.parallel = row.total_tokens;
    issueMap.set(row.issue_number, entry);
  }
  const perIssue = Array.from(issueMap.entries());
  const maxIssueTokens = Math.max(
    1,
    ...perIssue.flatMap(([, v]) => [v.single ?? 0, v.parallel ?? 0]),
  );

  const maxTokens = Math.max(single.avg_tokens, parallel.avg_tokens);
  const maxTools = Math.max(single.avg_tool_calls, parallel.avg_tool_calls);
  const maxLatency = Math.max(single.avg_latency_s, parallel.avg_latency_s);

  return (
    <section className="panel bench-panel spotlight-card" {...spotlight}>
      <div className="panel-header">
        <div>
          <h2>v0 Benchmark: Single vs. Parallel</h2>
          <div className="panel-sub">
            Live data from <code>/metrics</code> (<code>evals/benchmark_results.json</code>, 6 FastAPI issues)
          </div>
        </div>
        <div className="legend">
          <span className="legend-item">
            <i className="swatch single" /> Single Agent
          </span>
          <span className="legend-item">
            <i className="swatch parallel" /> Parallel Pipeline
          </span>
        </div>
      </div>

      <div className="bench-grid">
        <div className="bench-metric">
          <div className="bench-metric-head">
            <span>Avg Tokens / Issue</span>
            {parallel_vs_single_tokens_pct !== null && (
              <span className="delta-badge">{parallel_vs_single_tokens_pct}%</span>
            )}
          </div>
          <div className="bar-row">
            <span className="bar-label">Single</span>
            <div className="bar-track">
              <div
                className="bar-fill single"
                style={{ width: `${(single.avg_tokens / maxTokens) * 100}%` }}
              />
            </div>
            <span className="bar-val">{single.avg_tokens.toLocaleString()}</span>
          </div>
          <div className="bar-row">
            <span className="bar-label">Parallel</span>
            <div className="bar-track">
              <div
                className="bar-fill parallel"
                style={{ width: `${(parallel.avg_tokens / maxTokens) * 100}%` }}
              />
            </div>
            <span className="bar-val">{parallel.avg_tokens.toLocaleString()}</span>
          </div>
        </div>

        <div className="bench-metric">
          <div className="bench-metric-head">
            <span>Avg MCP Tool Calls</span>
            {parallel_vs_single_tools_pct !== null && (
              <span className="delta-badge">{parallel_vs_single_tools_pct}%</span>
            )}
          </div>
          <div className="bar-row">
            <span className="bar-label">Single</span>
            <div className="bar-track">
              <div
                className="bar-fill single"
                style={{ width: `${(single.avg_tool_calls / maxTools) * 100}%` }}
              />
            </div>
            <span className="bar-val">{single.avg_tool_calls}</span>
          </div>
          <div className="bar-row">
            <span className="bar-label">Parallel</span>
            <div className="bar-track">
              <div
                className="bar-fill parallel"
                style={{ width: `${(parallel.avg_tool_calls / maxTools) * 100}%` }}
              />
            </div>
            <span className="bar-val">{parallel.avg_tool_calls}</span>
          </div>
        </div>

        <div className="bench-metric">
          <div className="bench-metric-head">
            <span>Avg Latency (s)</span>
            <span className="v1-note">v1 capped ≤ 6 MCP calls</span>
          </div>
          <div className="bar-row">
            <span className="bar-label">Single</span>
            <div className="bar-track">
              <div
                className="bar-fill single"
                style={{ width: `${(single.avg_latency_s / maxLatency) * 100}%` }}
              />
            </div>
            <span className="bar-val">{single.avg_latency_s}s</span>
          </div>
          <div className="bar-row">
            <span className="bar-label">Parallel</span>
            <div className="bar-track">
              <div
                className="bar-fill parallel"
                style={{ width: `${(parallel.avg_latency_s / maxLatency) * 100}%` }}
              />
            </div>
            <span className="bar-val">{parallel.avg_latency_s}s</span>
          </div>
        </div>
      </div>

      <div className="per-issue-chart">
        <div className="section-label">Per-Issue Token Distribution (v0 Baseline)</div>
        <div className="issue-bars">
          {perIssue.map(([num, vals]) => (
            <div key={num} className="issue-col">
              <div className="col-pair">
                <div
                  className="vbar single"
                  style={{ height: `${Math.max(8, ((vals.single ?? 0) / maxIssueTokens) * 100)}%` }}
                  title={`#${num} Single: ${(vals.single ?? 0).toLocaleString()} tok`}
                />
                <div
                  className="vbar parallel"
                  style={{ height: `${Math.max(8, ((vals.parallel ?? 0) / maxIssueTokens) * 100)}%` }}
                  title={`#${num} Parallel: ${(vals.parallel ?? 0).toLocaleString()} tok`}
                />
              </div>
              <div className="col-label">
                #{num}
                {vals.injected && <span className="inj-dot" title="Prompt-injected case">*</span>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
