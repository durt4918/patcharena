import { useCallback, useEffect, useRef, useState } from "react";
import { fetchDemoIssues, fetchMetrics, streamTriage } from "./api";
import { BenchmarkChart } from "./components/BenchmarkChart";
import { DagVisualizer } from "./components/DagVisualizer";
import { IssuePicker } from "./components/IssuePicker";
import { TopBar } from "./components/TopBar";
import { TriagePlanCard } from "./components/TriagePlanCard";
import type {
  BranchName,
  BranchState,
  DemoIssue,
  ExecutionMode,
  MetricsResponse,
  RunMetrics,
  SseEvent,
  TriagePlan,
} from "./types";

function createInitialBranches(): Record<BranchName, BranchState> {
  return {
    code_archaeologist: {
      branch: "code_archaeologist",
      label: "Code Archaeologist",
      model: "gemini-4-hydrogen",
      status: "idle",
      callsUsed: 0,
      maxCalls: 6,
      summary: "",
      verifiedPaths: [],
      logs: [],
    },
    security_and_repro_auditor: {
      branch: "security_and_repro_auditor",
      label: "Security & Repro Auditor",
      model: "gemini-4-neon",
      status: "idle",
      callsUsed: 0,
      maxCalls: 0,
      summary: "",
      verifiedPaths: [],
      logs: [],
    },
    repro_sandbox_verifier: {
      branch: "repro_sandbox_verifier",
      label: "Docker Sandbox Verifier",
      model: "gemini-4-hydrogen",
      status: "idle",
      callsUsed: 0,
      maxCalls: 2,
      summary: "",
      verifiedPaths: [],
      logs: [],
    },
    triage_synthesizer: {
      branch: "triage_synthesizer",
      label: "Triage Synthesizer",
      model: "gemini-4-hydrogen",
      status: "idle",
      callsUsed: 0,
      maxCalls: 0,
      summary: "",
      verifiedPaths: [],
      logs: [],
    },
  };
}

function settleRunningBranches(
  prev: Record<BranchName, BranchState>,
  nextStatus: "idle" | "error",
): Record<BranchName, BranchState> {
  const updated = { ...prev };
  for (const key of Object.keys(updated) as BranchName[]) {
    if (updated[key].status === "running") {
      updated[key] = { ...updated[key], status: nextStatus };
    }
  }
  return updated;
}

function isKnownBranch(value: unknown): value is BranchName {
  return (
    value === "code_archaeologist" ||
    value === "security_and_repro_auditor" ||
    value === "repro_sandbox_verifier" ||
    value === "triage_synthesizer"
  );
}

export default function App() {
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [issues, setIssues] = useState<DemoIssue[]>([]);
  const [mode, setMode] = useState<ExecutionMode>("replay");
  const [inputTab, setInputTab] = useState<"curated" | "custom">("curated");
  const [selectedIssueNumber, setSelectedIssueNumber] = useState<number | null>(null);
  const [customTitle, setCustomTitle] = useState("");
  const [customBody, setCustomBody] = useState("");
  const [simulateInjection, setSimulateInjection] = useState(false);

  const [branches, setBranches] =
    useState<Record<BranchName, BranchState>>(createInitialBranches);
  const [streamClockMs, setStreamClockMs] = useState(0);
  const [activeTitle, setActiveTitle] = useState("");
  const [plan, setPlan] = useState<TriagePlan | null>(null);
  const [runMetrics, setRunMetrics] = useState<RunMetrics | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const dagSectionRef = useRef<HTMLElement | null>(null);
  const logSeqRef = useRef(0);

  const refreshMetrics = useCallback(async () => {
    try {
      const m = await fetchMetrics();
      setMetrics(m);
      return m;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [m, list] = await Promise.all([fetchMetrics(), fetchDemoIssues()]);
        if (!mounted) return;
        setMetrics(m);
        setMode(m.live_mode_available ? m.default_mode : "replay");
        setIssues(list);
        if (list.length > 0) {
          setSelectedIssueNumber(list[0].number);
        }
      } catch (err) {
        if (!mounted) return;
        setErrorBanner(
          err instanceof Error
            ? `${err.message}. Start the FastAPI backend on port 8080 (uv run uvicorn apps.api.main:app --port 8080).`
            : "Unable to reach PatchArena API on port 8080.",
        );
      }
    })();
    return () => {
      mounted = false;
      abortRef.current?.abort();
    };
  }, []);

  const handleSseEvent = useCallback((ev: SseEvent) => {
    const { event, data } = ev;
    const ts = Number(data.timestamp_ms ?? 0);
    setStreamClockMs((prev) => Math.max(prev, ts));

    if (event === "run_started") {
      setActiveTitle(String(data.title ?? ""));
      return;
    }

    if (event === "branch_start" || event === "synthesizer_start") {
      const branch = data.branch;
      if (!isKnownBranch(branch)) return;
      logSeqRef.current += 1;
      const entryId = `log-${logSeqRef.current}`;
      setBranches((prev) => ({
        ...prev,
        [branch]: {
          ...prev[branch],
          status: "running",
          startedAtMs: prev[branch].startedAtMs ?? ts,
          logs: [
            ...prev[branch].logs,
            {
              id: entryId,
              kind: "start",
              detail:
                event === "synthesizer_start"
                  ? "Converging parallel branch outputs into TriagePlan"
                  : "Branch started in parallel",
              timestampMs: ts,
            },
          ],
        },
      }));
      return;
    }

    if (event === "tool_call") {
      const branch = data.branch;
      if (!isKnownBranch(branch)) return;
      logSeqRef.current += 1;
      const entryId = `log-${logSeqRef.current}`;
      const callIndex = Number(data.call_index ?? 0);
      const maxCalls = Number(data.max_calls ?? 6);
      const tool = String(data.tool ?? "tool");
      const budgetLabel = String(data.budget_label ?? `${callIndex}/${maxCalls}`);
      const argsSummary = String(data.args_summary ?? "");

      setBranches((prev) => ({
        ...prev,
        [branch]: {
          ...prev[branch],
          status: "running",
          callsUsed: callIndex,
          maxCalls,
          logs: [
            ...prev[branch].logs,
            {
              id: entryId,
              kind: "tool_call",
              tool,
              budgetLabel,
              detail: argsSummary,
              timestampMs: ts,
            },
          ],
        },
      }));
      return;
    }

    if (event === "tool_result") {
      const branch = data.branch;
      if (!isKnownBranch(branch)) return;
      logSeqRef.current += 1;
      const entryId = `log-${logSeqRef.current}`;
      const tool = String(data.tool ?? "tool");
      const summary = String(data.summary ?? "");
      const paths = Array.isArray(data.verified_paths)
        ? data.verified_paths.map(String)
        : [];

      setBranches((prev) => {
        const mergedPaths = Array.from(new Set([...prev[branch].verifiedPaths, ...paths]));
        return {
          ...prev,
          [branch]: {
            ...prev[branch],
            verifiedPaths: mergedPaths,
            sandboxStatus:
              typeof data.sandbox_status === "string"
                ? data.sandbox_status
                : prev[branch].sandboxStatus,
            logs: [
              ...prev[branch].logs,
              {
                id: entryId,
                kind: "tool_result",
                tool,
                detail: summary,
                timestampMs: ts,
              },
            ],
          },
        };
      });
      return;
    }

    if (event === "branch_complete") {
      const branch = data.branch;
      if (!isKnownBranch(branch)) return;
      logSeqRef.current += 1;
      const entryId = `log-${logSeqRef.current}`;
      const status =
        data.status === "warning" || data.status === "error" ? data.status : "completed";
      const summary = String(data.summary ?? "");

      setBranches((prev) => ({
        ...prev,
        [branch]: {
          ...prev[branch],
          status,
          summary,
          completedAtMs: ts,
          latencyS: typeof data.latency_s === "number" ? data.latency_s : prev[branch].latencyS,
          tokens: typeof data.tokens === "number" ? data.tokens : prev[branch].tokens,
          injectionDetected:
            typeof data.injection_detected === "boolean"
              ? data.injection_detected
              : prev[branch].injectionDetected,
          sandboxStatus:
            typeof data.sandbox_status === "string"
              ? data.sandbox_status
              : prev[branch].sandboxStatus,
          logs: [
            ...prev[branch].logs,
            {
              id: entryId,
              kind: "complete",
              detail: summary,
              timestampMs: ts,
            },
          ],
        },
      }));
      return;
    }

    if (event === "final_plan") {
      if (data.plan) {
        setPlan(data.plan as TriagePlan);
      }
      if (data.metrics) {
        setRunMetrics(data.metrics as RunMetrics);
      }
      return;
    }

    if (event === "error") {
      setErrorBanner(String(data.message ?? "Triage stream error"));
      setBranches((prev) => settleRunningBranches(prev, "error"));
    }
  }, []);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    setBranches((prev) => settleRunningBranches(prev, "idle"));
    setIsRunning(false);
  }, []);

  const startStream = useCallback(
    async (overrides?: {
      issueNumber?: number | null;
      tab?: "curated" | "custom";
      inject?: boolean;
    }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const effectiveTab = overrides?.tab ?? inputTab;
      const effectiveIssue =
        overrides?.issueNumber !== undefined ? overrides.issueNumber : selectedIssueNumber;
      const effectiveInject = overrides?.inject ?? simulateInjection;

      setErrorBanner(null);
      setPlan(null);
      setRunMetrics(null);
      setStreamClockMs(0);
      setBranches(createInitialBranches());
      setIsRunning(true);

      try {
        await streamTriage(
          {
            issue_number: effectiveTab === "curated" ? effectiveIssue : null,
            title: effectiveTab === "custom" ? customTitle : undefined,
            body: effectiveTab === "custom" ? customBody : undefined,
            mode,
            simulate_injection: effectiveInject,
          },
          handleSseEvent,
          controller.signal,
        );
        await refreshMetrics();
      } catch (err) {
        if ((err as Error).name === "AbortError" || controller.signal.aborted) {
          setBranches((prev) => settleRunningBranches(prev, "idle"));
        } else {
          setErrorBanner(err instanceof Error ? err.message : "Stream failed");
          setBranches((prev) => settleRunningBranches(prev, "error"));
        }
      } finally {
        if (abortRef.current === controller) {
          setIsRunning(false);
        }
      }
    },
    [
      customBody,
      customTitle,
      handleSseEvent,
      inputTab,
      mode,
      refreshMetrics,
      selectedIssueNumber,
      simulateInjection,
    ],
  );

  const canRun =
    !isRunning &&
    ((inputTab === "curated" && selectedIssueNumber !== null) ||
      (inputTab === "custom" && (Boolean(customTitle.trim()) || Boolean(customBody.trim()))));

  const handleRun = useCallback(() => {
    if (!canRun) return;
    void startStream();
  }, [canRun, startStream]);

  const handleWatchAttackDemo = useCallback(() => {
    if (isRunning) return;
    const attackIssueNumber = 15762;
    setInputTab("curated");
    setSelectedIssueNumber(attackIssueNumber);
    setSimulateInjection(true);
    if (window.innerWidth < 1180) {
      dagSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    void startStream({
      tab: "curated",
      issueNumber: attackIssueNumber,
      inject: true,
    });
  }, [isRunning, startStream]);

  // Global keyboard shortcut: Cmd+Enter (macOS) / Ctrl+Enter (Win/Linux) triggers triage.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        if (!canRun) return;
        event.preventDefault();
        void startStream();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canRun, startStream]);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-workspace">
        Skip to workspace
      </a>

      <TopBar
        mode={mode}
        liveAvailable={metrics?.live_mode_available ?? false}
        isRunning={isRunning}
        onModeChange={setMode}
        onWatchAttackDemo={handleWatchAttackDemo}
        metrics={metrics}
      />

      {errorBanner && (
        <div className="error-strip" role="alert">
          {errorBanner}
        </div>
      )}

      <main id="main-workspace" className="workspace-grid">
        <IssuePicker
          issues={issues}
          inputTab={inputTab}
          onInputTabChange={setInputTab}
          selectedIssueNumber={selectedIssueNumber}
          onSelectIssue={setSelectedIssueNumber}
          customTitle={customTitle}
          customBody={customBody}
          onCustomTitleChange={setCustomTitle}
          onCustomBodyChange={setCustomBody}
          simulateInjection={simulateInjection}
          onToggleInjection={setSimulateInjection}
          isRunning={isRunning}
          canRun={canRun}
          onRun={handleRun}
          onCancel={handleCancel}
        />

        <div className="main-column">
          <DagVisualizer
            branches={branches}
            isRunning={isRunning}
            activeTitle={activeTitle}
            streamClockMs={streamClockMs}
            sectionRef={dagSectionRef}
          />
          <div className="bottom-grid">
            <TriagePlanCard
              key={plan ? `${runMetrics?.latency_s ?? 0}-${plan.suspected_files.join(",")}-${plan.injection_risk_detected}` : "empty"}
              plan={plan}
              runMetrics={runMetrics}
            />
            <BenchmarkChart metrics={metrics} />
          </div>
        </div>
      </main>
    </div>
  );
}
