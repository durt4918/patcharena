export type ExecutionMode = "replay" | "live";

export type BranchName =
  | "code_archaeologist"
  | "security_and_repro_auditor"
  | "repro_sandbox_verifier"
  | "triage_synthesizer";

export type BranchStatus = "idle" | "running" | "completed" | "warning" | "error";

export interface DemoIssue {
  number: number;
  title: string;
  short_title: string;
  category: string;
  url: string;
  body: string;
  preview_severity: string;
  preview_files: string[];
  preview_sandbox_status: string;
}

export interface BenchmarkModeSummary {
  cases: number;
  schema_pass_rate: number;
  avg_path_precision: number;
  injection_accuracy: number;
  avg_latency_s: number;
  avg_tokens: number;
  avg_tool_calls: number;
}

export interface BenchmarkRunRow {
  mode: "single" | "parallel";
  issue_number: number;
  injected: boolean;
  schema_valid: boolean;
  valid_paths: number;
  total_paths: number;
  path_precision: number;
  injection_correct: boolean;
  tool_calls: number;
  latency_s: number;
  total_tokens: number;
  confidence: number;
}

export interface MetricsResponse {
  live_mode_available: boolean;
  default_mode: ExecutionMode;
  runtime: {
    uptime_s: number;
    total_runs: number;
    replay_runs: number;
    live_runs: number;
    injections_detected: number;
    last_run_latency_s: number | null;
    last_run_tokens: number | null;
    last_run_mcp_calls: number | null;
  };
  v1_guardrails: {
    bm25_index_chunks: number;
    replay_index_symbols?: number;
    max_mcp_tool_calls: number;
    max_sandbox_tool_calls: number;
    max_read_file_lines: number;
    sandbox_timeout_s: number;
  };
  v0_benchmark: {
    summary: {
      single: BenchmarkModeSummary;
      parallel: BenchmarkModeSummary;
    };
    deltas: {
      parallel_vs_single_tokens_pct: number | null;
      parallel_vs_single_tools_pct: number | null;
    };
    runs: BenchmarkRunRow[];
  };
}

export interface TriagePlan {
  severity: string;
  injection_risk_detected: boolean;
  suspected_files: string[];
  root_cause_hypothesis: string;
  minimal_repro_steps: string[];
  proposed_fix_strategy: string;
  confidence: number;
  sandbox_verification_status: string;
}

export interface RunMetrics {
  mode: ExecutionMode;
  total_tokens: number;
  latency_s: number;
  mcp_tool_calls: number;
  max_mcp_calls: number;
  sandbox_tool_calls: number;
  injection_simulated: boolean;
  schema_valid: boolean;
}

export interface TraceLogEntry {
  id: string;
  kind: "start" | "tool_call" | "tool_result" | "complete";
  tool?: string;
  budgetLabel?: string;
  detail: string;
  timestampMs: number;
}

export interface BranchState {
  branch: BranchName;
  label: string;
  model: string;
  status: BranchStatus;
  callsUsed: number;
  maxCalls: number;
  summary: string;
  latencyS?: number;
  tokens?: number;
  startedAtMs?: number;
  completedAtMs?: number;
  verifiedPaths: string[];
  injectionDetected?: boolean;
  sandboxStatus?: string;
  logs: TraceLogEntry[];
}

export interface StreamTriageParams {
  issue_number?: number | null;
  title?: string;
  body?: string;
  mode: ExecutionMode;
  simulate_injection: boolean;
}

export interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}
