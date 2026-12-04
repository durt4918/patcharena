import type {
  DemoIssue,
  MetricsResponse,
  SseEvent,
  StreamTriageParams,
} from "./types";

const API_BASE =
  (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ||
  "";

export async function fetchMetrics(): Promise<MetricsResponse> {
  const res = await fetch(`${API_BASE}/metrics`);
  if (!res.ok) {
    throw new Error(`Failed to fetch /metrics (${res.status})`);
  }
  return (await res.json()) as MetricsResponse;
}

export async function fetchDemoIssues(): Promise<DemoIssue[]> {
  const res = await fetch(`${API_BASE}/api/demo/issues`);
  if (!res.ok) {
    throw new Error(`Failed to fetch /api/demo/issues (${res.status})`);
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
    throw new Error(`Stream request failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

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
      const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      onEvent({ event: eventName, data: parsed });
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const block of parts) {
      processBlock(block);
    }
  }

  if (buffer.trim()) {
    processBlock(buffer);
  }
}
