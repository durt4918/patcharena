import type {
  DemoIssue,
  MetricsResponse,
  SseEvent,
  StreamTriageParams,
} from "./types";

export const DEFAULT_DEV_API_BASE_URL = "http://127.0.0.1:8080";

const rawEnvBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
// In production builds (single-container FastAPI + SPA), default to same-origin relative URLs ("").
// In local Vite dev (`npm run dev`), relative URLs route cleanly through vite.config.ts proxy -> 127.0.0.1:8080.
export const API_BASE = rawEnvBase ? rawEnvBase.replace(/\/$/, "") : "";

async function readErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: unknown };
    if (typeof body.detail === "string") {
      return body.detail;
    }
    if (Array.isArray(body.detail) && body.detail.length > 0) {
      const first = body.detail[0] as { msg?: string };
      if (first?.msg) return first.msg;
    }
  } catch {
    // Ignore non-JSON error responses.
  }
  return fallback;
}

export async function fetchMetrics(): Promise<MetricsResponse> {
  const res = await fetch(`${API_BASE}/metrics`);
  if (!res.ok) {
    throw new Error(await readErrorDetail(res, `Failed to fetch /metrics (${res.status})`));
  }
  return (await res.json()) as MetricsResponse;
}

export async function fetchDemoIssues(): Promise<DemoIssue[]> {
  const res = await fetch(`${API_BASE}/api/demo/issues`);
  if (!res.ok) {
    throw new Error(
      await readErrorDetail(res, `Failed to fetch /api/demo/issues (${res.status})`),
    );
  }
  const payload = (await res.json()) as { count: number; issues: DemoIssue[] };
  return payload.issues;
}

export async function streamTriage(
  params: StreamTriageParams,
  onEvent: (ev: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_BASE}/api/triage/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
    signal,
  });

  if (!res.ok || !res.body) {
    const msg = await readErrorDetail(res, `Stream request failed (${res.status})`);
    throw new Error(msg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let receivedTerminalEvent = false;

  const processBlock = (rawBlock: string) => {
    const trimmed = rawBlock.trim();
    if (!trimmed) return;
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length > 0) {
      try {
        const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
        if (eventName === "run_complete" || eventName === "error") {
          receivedTerminalEvent = true;
        }
        onEvent({ event: eventName, data: parsed });
      } catch {
        // Ignore truncated trailing frame on abrupt network close.
      }
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const block of parts) {
        processBlock(block);
      }
    }

    if (buffer.trim()) {
      processBlock(buffer);
    }

    if (!receivedTerminalEvent && !signal?.aborted) {
      throw new Error("SSE stream disconnected before triage completed.");
    }
  } finally {
    if (signal?.aborted) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation cleanup errors.
      }
    }
    reader.releaseLock();
  }
}
