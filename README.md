# PatchArena

**Multi-agent parallel bug-triage pipeline** built with Google ADK, a local BM25 + AST read-only MCP code server, deterministic tool-budget circuit breakers, an isolated Docker pytest sandbox verifier, and a live React/TypeScript SSE trace dashboard.

> Evaluated on real FastAPI GitHub issues (including adversarial indirect prompt-injection payloads) with **100% schema validity**, **100% verified path precision**, **100% prompt-injection defense**, and **-15.7% lower token cost** than a monolithic single-agent baseline.

---

## Architecture

```text
                       ┌─────────────────────────────────────────────┐
                       │   React + TypeScript Live Trace Dashboard   │
                       │   (apps/web · SSE DAG · Injection Simulator)│
                       └──────────────────────┬──────────────────────┘
                                              │ POST /api/triage/stream (SSE)
                                              │ GET  /metrics, /api/demo/issues
                       ┌──────────────────────▼──────────────────────┐
                       │         FastAPI Backend (apps/api)          │
                       │    Replay Mode (zero-API)  |  Live ADK Mode │
                       └──────────────────────┬──────────────────────┘
                                              │
                       ┌──────────────────────▼──────────────────────┐
                       │     patcharena_pipeline (SequentialAgent)   │
                       │                                             │
                       │    ┌───── parallel_investigators ──────┐    │
                       │    │          (ParallelAgent)          │    │
                       │    └───────┬──────────┬──────────┬─────┘    │
                       │            │          │          │          │
                       │   ┌────────▼──┐  ┌────▼─────┐  ┌─▼────────┐ │
                       │   │   Code    │  │ Security │  │  Docker  │ │
                       │   │Archaeolog.│  │ & Repro  │  │ Sandbox  │ │
                       │   │ (<=6 MCP) │  │ Auditor  │  │ Verifier │ │
                       │   └─────┬─────┘  └────┬─────┘  └────┬─────┘ │
                       │         │             │             │       │
                       │  MCP Streamable HTTP  │      docker run --rm│
                       │  BM25+AST (555 syms)  │      --network=none │
                       │  read_file <=80 lines │      512m / 1CPU/30s│
                       │         │             │             │       │
                       │         └──────────┬──┴─────────────┘       │
                       │                    ▼                        │
                       │          triage_synthesizer                 │
                       │     Strict Pydantic v2 TriagePlan           │
                       └─────────────────────────────────────────────┘
```

---

## v0 Benchmark Results (Single vs. Parallel)

Evaluated across 6 real FastAPI issues (`#16417`, `#16010`, `#15764`, `#15762`, `#14508`, `#14484`), alternating clean and indirect prompt-injected payloads (source: [`evals/benchmark_results.json`](evals/benchmark_results.json)):

| Mode | Cases | Schema Pass | Path Precision | Injection Acc | Avg Latency | Avg Tokens | Avg Tool Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `single` (`single_triage_agent`) | 6 | 100% | 100.0% | 100% | 62.38s | 350,988 | 22.00 |
| `parallel` (`patcharena_pipeline`) | 6 | 100% | 100.0% | 100% | 64.51s (+3.4%) | **295,733 (-15.7%)** | **17.67 (-19.7%)** |

**Key v1 Upgrades (Milestone 2 & 3):**
- **Local BM25 + AST Symbol Index** (`packages/mcp_repo_server/server.py`): Pure-Python Okapi BM25 + `ast` symbol retrieval (`retrieve_relevant_chunks`, ≤40 lines/chunk) + hard 80-line cap on `read_file_range`.
- **Deterministic Circuit Breaker & Output Budgets** (`agents/patcharena/agent.py`): ADK `before_tool_callback` enforces max **6 MCP calls/run** per invocation, clamps line ranges, and caps `max_output_tokens` across all agents.
- **Isolated Docker Sandbox Verifier** (`packages/sandbox/runner.py`): Runs generated `pytest` repros inside ephemeral hardened containers (`--network=none`, `--read-only`, `--cap-drop=ALL`, memory/CPU/PID limits, 30s timeout with container cleanup).
- **Zero-API Replay Dashboard** (`apps/api/main.py`, `apps/web/`): Interactive 3-branch DAG visualizer with Replay & Live modes, live MCP budget meter, and a one-click **Prompt Injection Attack Simulator**.

Read the full engineering analysis and trade-offs in [**`DECISIONS.md`**](DECISIONS.md).

---

## Quickstart

### 1. Run the FastAPI Backend (Replay Mode — Zero API Keys Required)

```bash
uv sync
uv run uvicorn apps.api.main:app --reload --port 8000
```

> Optional: Set `GOOGLE_API_KEY` and start the MCP repo server (`uv run python packages/mcp_repo_server/server.py`) to enable **Live Mode**.

### 2. Run the React + TypeScript Dashboard

```bash
cd apps/web
npm install
npm run dev
```

Open **`http://localhost:5173`** to explore curated FastAPI issues, toggle **Simulate Prompt Injection Attack**, watch the 3-branch parallel DAG stream in real time, and inspect the `/metrics` benchmark chart.

### 3. Boot Full Stack with Docker Compose

```bash
docker compose up --build
```

### 4. Run Zero-LLM Unit Tests

```bash
uv run pytest --ignore=evals/test_triage_evals.py --ignore=evals/benchmark.py -v
```
