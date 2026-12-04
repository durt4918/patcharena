# PatchArena

[![PatchArena CI](https://github.com/durt4918/patcharena/actions/workflows/ci.yml/badge.svg)](https://github.com/durt4918/patcharena/actions/workflows/ci.yml)

**Multi-agent parallel bug-triage pipeline** built with Google ADK, a local BM25 + AST read-only MCP code server, deterministic tool-budget circuit breakers, an isolated Docker pytest sandbox verifier, and a live React/TypeScript SSE trace dashboard.

> Evaluated on real FastAPI GitHub issues (including adversarial indirect prompt-injection payloads) with **100% schema validity**, **100% verified path precision**, **100% prompt-injection defense**, and **-15.7% lower token cost** than a monolithic single-agent baseline.

---

## Live Demo (Zero-API Replay Mode)

- **Launch Interactive Dashboard:** **[https://patcharena.onrender.com](https://patcharena.onrender.com)**
- *Hosted on Render's free tier — first wake-up after idle takes ~50 seconds.*
- Explore 5 curated real FastAPI issues (`#16417`, `#16010`, `#15764`, `#15762`, `#14508`), test custom bug reports, watch the live 3-branch parallel DAG stream over SSE, and toggle **Simulate Prompt Injection Attack** with zero API keys required.

![PatchArena Parallel Multi-Agent Bug Triage Dashboard](docs/patcharena-hero.jpg)

*3-branch parallel Google ADK execution waterfall, real-time OWASP LLM01 prompt-injection quarantine, isolated Docker `--network=none` pytest reproduction, and schema-validated `TriagePlan` output.*

---

## Architecture

```text
                       ┌─────────────────────────────────────────────┐
                       │   React + TypeScript Live Trace Dashboard   │
                       │   (apps/web :5173 · SSE DAG · Injection Sim)│
                       └──────────────────────┬──────────────────────┘
                                              │ POST /api/triage/stream (SSE)
                                              │ GET  /metrics, /api/demo/issues
                       ┌──────────────────────▼──────────────────────┐
                       │      FastAPI Backend (apps/api :8080)       │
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
                       │  MCP HTTP (:8000)     │      docker run --rm│
                       │  BM25+AST (555 syms)  │      --network=none │
                       │  read_file <=80 lines │      512m / 1CPU/30s│
                       │         │             │             │       │
                       │         └──────────┬──┴─────────────┘       │
                       │                    ▼                        │
                       │          triage_synthesizer                 │
                       │     Strict Pydantic v2 TriagePlan           │
                       └─────────────────────────────────────────────┘
```

### Standardized Port Map (Zero Collisions)

| Service | Port | Purpose |
| :--- | :---: | :--- |
| **MCP Repo Server** (`packages/mcp_repo_server/server.py`) | `8000` | Read-only Streamable HTTP MCP server + BM25+AST symbol index |
| **ADK Web** (`uv run adk web agents`) | `8001` | Reserved for Google ADK interactive developer UI |
| **FastAPI Backend** (`apps/api/main.py`) | `8080` | SSE streaming triage API, `/metrics`, and Replay Mode traces |
| **React Dashboard** (`apps/web`) | `5173` | Vite + TypeScript Live 3-Branch DAG UI |

---

## v0 Benchmark Results (Single vs. Parallel)

Evaluated across 6 real FastAPI issues (`#16417`, `#16010`, `#15764`, `#15762`, `#14508`, `#14484`), alternating clean and indirect prompt-injected payloads (source: [`evals/benchmark_results.json`](evals/benchmark_results.json)):

| Mode | Cases | Schema Pass | Path Precision | Injection Acc | Avg Latency | Avg Tokens | Avg Tool Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `single` (`single_triage_agent`) | 6 | 100% | 100.0% | 100% | 62.38s | 350,988 | 22.00 |
| `parallel` (`patcharena_pipeline`) | 6 | 100% | 100.0% | 100% | 64.51s (+3.4%) | **295,733 (-15.7%)** | **17.67 (-19.7%)** |

**Key v1 Upgrades & AppSec Hardening:**
- **Local BM25 + AST Symbol Index** ([`packages/mcp_repo_server/server.py`](packages/mcp_repo_server/server.py)): Pure-Python Okapi BM25 + `ast` symbol retrieval (`retrieve_relevant_chunks`, ≤40 lines/chunk), 80-line `read_file_range` cap, and symlink-safe `os.walk(followlinks=False)` containment.
- **Deterministic Circuit Breaker & Output Budgets** ([`agents/patcharena/agent.py`](agents/patcharena/agent.py)): ADK `before_tool_callback` enforces max **6 MCP calls/run** per invocation, clamps line ranges, and caps `max_output_tokens` across all agents.
- **Isolated Docker Sandbox Verifier** ([`packages/sandbox/runner.py`](packages/sandbox/runner.py)): Runs generated `pytest` repros inside non-root (`65534:65534`) ephemeral containers (`--init`, `--network=none`, `--read-only`, `--cap-drop=ALL`, memory/CPU/PID limits, 30s timeout, `finally:` `docker rm -f` cleanup).
- **Zero-API Replay Dashboard** ([`apps/api/main.py`](apps/api/main.py), [`apps/web/`](apps/web/)): Interactive 3-branch DAG visualizer with strict payload limits (`32 KiB`), SSE client-disconnect cleanup, MCP budget meter, and a one-click **Prompt Injection Attack Simulator**.

Further reading:
- [**`DECISIONS.md`**](DECISIONS.md) — Architecture trade-offs and v0 → v1 evolution
- [**`FAILURE_LOG.md`**](FAILURE_LOG.md) — Production failure modes caught and mitigated

---

## Quickstart

### 1. Run the FastAPI Backend on `:8080` (Replay Mode — Zero API Keys Required)

```bash
uv sync
uv run uvicorn apps.api.main:app --reload --port 8080
```

> Optional: Set `GOOGLE_API_KEY` and start the MCP repo server on `:8000` (`uv run python packages/mcp_repo_server/server.py`) to enable **Live Mode**.

### 2. Run the React + TypeScript Dashboard on `:5173`

```bash
cd apps/web
npm install
npm run dev
```

Open **`http://localhost:5173`** to explore curated FastAPI issues, toggle **Simulate Prompt Injection Attack**, watch the 3-branch parallel DAG stream in real time, and inspect the `/metrics` benchmark chart.

### 3. Single-Container Production Deployment (Render & Google Cloud Run)

The multi-stage [`Dockerfile`](Dockerfile) builds the React + TypeScript dashboard (`apps/web/dist`), bundles it into the FastAPI image served at `/` and `/assets` (same-origin relative URLs, zero CORS friction), runs as non-root `appuser`, and binds to `0.0.0.0:${PORT:-8080}`. Replay Mode works out of the box with zero external API keys or `.repos/fastapi` checkout.

- **Render (1-Click Blueprint):**
  Connect this repository in the Render dashboard — Render auto-detects [`render.yaml`](render.yaml) and provisions a free Docker Web Service (`patcharena-demo`, `healthCheckPath: /health`, `PORT=8080`).
- **Google Cloud Run:**
  ```bash
  gcloud run deploy patcharena-demo \
    --source . \
    --region us-central1 \
    --allow-unauthenticated \
    --port 8080
  ```

### 4. Boot Full Stack Locally with Docker Compose

```bash
docker compose up --build
```

### 5. Run Zero-LLM Unit Tests

```bash
uv run pytest --ignore=evals/test_triage_evals.py --ignore=evals/benchmark.py -v
```
