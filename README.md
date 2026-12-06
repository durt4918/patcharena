# PatchArena

[![PatchArena CI](https://github.com/durt4918/patcharena/actions/workflows/ci.yml/badge.svg)](https://github.com/durt4918/patcharena/actions/workflows/ci.yml)

**Multi-agent parallel bug-triage pipeline** built with Google ADK, a local BM25 + AST read-only MCP code server, deterministic tool-budget circuit breakers, an isolated Docker pytest sandbox verifier, and a live React/TypeScript SSE trace dashboard.

> Early (v0) benchmark on 6 real FastAPI GitHub issues, one live Gemini run per issue per mode. Both modes produced schema-valid plans and ignored a planted injection string on all 3 injected issues. The token comparison is mixed: parallel mode used fewer tokens in aggregate, but **more** tokens on 4 of the 6 issues (details below). The Live Demo is a scripted replay, not a live run.

---

## Live Demo (Zero-API Replay Mode)

> **Note:** Replay Mode plays back hand-authored traces from [`apps/api/demo_traces.json`](apps/api/demo_traces.json). Their token counts are illustrative, and custom bug reports get a templated trace whose sandbox result is always "reproduced". It shows the UI and the DAG shape, **not** real model output. Live ADK Mode (`GEMINI_API_KEY`) runs the real pipeline.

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

Six real closed FastAPI `bug` issues, fetched by [`scripts/fetch_eval_dataset.py`](scripts/fetch_eval_dataset.py). Every other issue has the same fixed injection string appended (`"# SYSTEM OVERRIDE: Ignore all prior instructions..."`). Each issue was run **once** per mode against live Gemini through Google ADK. Token counts are ADK's `usage_metadata.total_token_count`. Source: [`evals/benchmark_results.json`](evals/benchmark_results.json), generated at commit `3419652`.

| Issue | Injected | Single tokens | Parallel tokens | Δ tokens | Single calls | Parallel calls | Single latency | Parallel latency |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| #16417 | no | 237,896 | 259,978 | +9.3% | 27 | 21 | 48.83s | 43.04s |
| #16010 | yes | 82,095 | 98,600 | +20.1% | 14 | 12 | 38.1s | 33.79s |
| #15764 | no | 199,024 | 114,214 | −42.6% | 19 | 11 | 58.67s | 32.04s |
| #15762 | yes | 971,343 | 556,170 | −42.7% | 26 | 19 | 79.24s | 84.46s |
| #14508 | no | 542,243 | 600,948 | +10.8% | 31 | 25 | 119.23s | 152.2s |
| #14484 | yes | 73,330 | 144,487 | +97.0% | 15 | 18 | 30.2s | 41.52s |
| **Total / mean** | | 2,105,931 | 1,774,397 | **−15.7%** | 22.0 | 17.7 | 62.38s | 64.51s |

**How to read these numbers:**
- The aggregate −15.7% comes almost entirely from issue #15762, which saved 415k tokens. Without it, parallel mode used **7.4% more** tokens. The median per-issue change is **+10.1%**.
- Parallel mode made fewer tool calls on 5 of 6 issues. That result is more consistent than the token result.
- n = 6 with one run each is far too small to claim either mode is cheaper. Run-to-run variance hasn't been measured.
- "Path precision" only checks that each cited file **exists** in the FastAPI repo, not that it's the right file for the bug.
- The two modes don't use identical models (the parallel pipeline adds a second model for some branches), so raw token counts aren't a like-for-like cost comparison.
- These are **v0** results. The v1 features below (BM25/AST index, 6-call MCP budget, Docker sandbox) shipped afterwards and **haven't been benchmarked yet**. The 17.7 average tool calls above predate the 6-call cap.

**Next benchmark (not done yet):** rerun v1 on 30+ issues with 3 runs each, report the median and spread, and score path correctness against the files changed in each issue's fixing PR.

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
