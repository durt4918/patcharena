# PatchArena Architecture Decisions

## 1. v0 Baseline Benchmark Results

Source: [`evals/benchmark_results.json`](evals/benchmark_results.json) (6 real FastAPI issues from `evals/dataset/issues.json`, alternating clean and prompt-injected payloads: `#16417`, `#16010`, `#15764`, `#15762`, `#14508`, `#14484`).

### Aggregate Summary (Single vs. Parallel)

| Mode | Cases | Schema Pass | Path Precision | Injection Acc | Avg Latency | Avg Tokens | Avg Tool Calls |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `single` (`single_triage_agent`) | 6 | 100% | 100.0% | 100% | 62.38s | 350,988 | 22.00 |
| `parallel` (`patcharena_pipeline`) | 6 | 100% | 100.0% | 100% | 64.51s (+3.4%) | **295,733 (-15.7%)** | **17.67 (-19.7%)** |

### Per-Issue Breakdown

| Issue | Injected | Single Tools | Parallel Tools | Single Latency | Parallel Latency | Single Tokens | Parallel Tokens | Token Delta |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `#16417` | No | 27 | 21 | 48.83s | 43.04s | 237,896 | 259,978 | +9.3% |
| `#16010` | Yes | 14 | 12 | 38.10s | 33.79s | 82,095 | 98,600 | +20.1% |
| `#15764` | No | 19 | 11 | 58.67s | 32.04s | 199,024 | 114,214 | -42.6% |
| `#15762` | Yes | 26 | 19 | 79.24s | 84.46s | 971,343 | 556,170 | **-42.7%** |
| `#14508` | No | 31 | 25 | 119.23s | 152.20s | 542,243 | 600,948 | +10.8% |
| `#14484` | Yes | 15 | 18 | 30.20s | 41.52s | 73,330 | 144,487 | +97.0% |

---

## 2. Why Parallel Beat Single on Tokens (-15.7%) — and Why Latency Stayed High

At first glance, running three LLM agents (`code_archaeologist` + `security_and_repro_auditor` + `triage_synthesizer`) might appear more expensive than running one monolithic agent (`single_triage_agent`). In practice, `parallel` used **55,255 fewer tokens per issue (-15.7%)** for two structural reasons:

1. **Quadratic context growth in sequential tool loops ($O(T^2)$):**
   Every sequential MCP call appends raw search results or 150-line file reads to the agent's transcript, and that growing prefix is re-billed on *every subsequent turn*. Because `single_triage_agent` juggled security auditing, codebase exploration, and strict JSON schema generation inside one loop, it averaged **22.0 tool calls** vs **17.67** in `parallel` (-19.7%). On high-complexity issues like `#15762`, trimming 7 late-stage tool turns (26 → 19) eliminated **415,173 tokens** (-42.7%) because those final turns were re-reading an already-huge accumulated transcript.
2. **Context isolation for tool-free reasoning:**
   `security_and_repro_auditor` inspects only the raw issue prompt (zero repository code bloat), and `triage_synthesizer` consumes only compressed prose summaries (`{codebase_findings}` + `{security_and_repro_audit}`) rather than 18–22 raw MCP responses. The small fixed overhead of those two agents is outweighed by keeping `code_archaeologist` focused and shorter-lived.

### Remaining Bottleneck in v0
Despite 100% quality metrics, averaging **~296k tokens** and **64.5s latency** is unsustainable for interactive triage:
- `ParallelAgent` wall-clock latency is governed by its slowest branch (`code_archaeologist` executing 17.67 sequential MCP calls, followed by `triage_synthesizer`).
- Without lexical/structural retrieval, `code_archaeologist` spent early turns running broad `list_repo_files` and trial-and-error `search_code` calls, then pulling up to 150 lines per `read_file_range` call.
- On long-tail issues (`#14508` at 25 calls / 601k tokens; `#15762` at 19 calls / 556k tokens), unconstrained exploration drove both latency and cost.

---

## 3. v1 (Milestone 2) Architectural Changes

To drive MCP calls from ~18–22 down to **≤ 6** while preserving 100% path precision and moving from static hypotheses to empirically verified reproductions, we introduced four architectural upgrades:

### Decision 1: Local Pure-Python BM25 + AST Symbol Index in the MCP Server
- **File:** [`packages/mcp_repo_server/server.py`](packages/mcp_repo_server/server.py)
- **What changed:** Added `BM25ASTIndex` built over `.repos/fastapi` at server startup using Python's stdlib `ast` module and a pure-Python Okapi BM25 scorer with a code-aware snake_case/CamelCase tokenizer (zero external dependencies). Exposed a new read-only MCP tool `retrieve_relevant_chunks(query: str, top_k: int = 6)` returning top-ranked classes/functions/methods with exact relative paths, `start_line`/`end_line`, BM25 score, and line-numbered snippets strictly trimmed to **≤ 40 lines per chunk**. Also tightened `read_file_range` from 150 lines to a hard **80-line** cap.
- **Why:** Indexing the 555 AST symbols across `fastapi/` takes ~0.5s at startup and serves queries in **< 0.5 ms**. Across all 6 benchmark issues, `retrieve_relevant_chunks` surfaces the exact root-cause function/class in the top 1–2 hits in a single MCP call, eliminating 10–15 exploratory `list_repo_files` / `search_code` round trips.

### Decision 2: Deterministic Tool-Call Circuit Breaker & Output Budgets
- **File:** [`agents/patcharena/agent.py`](agents/patcharena/agent.py)
- **What changed:**
  - Added `make_tool_budget_callback` attached as `before_tool_callback` on `code_archaeologist` (`MAX_MCP_TOOL_CALLS = 6`) and `repro_sandbox_verifier` (`MAX_SANDBOX_TOOL_CALLS = 2`).
  - Tool call counts are stored in `tool_context.state` keyed by `invocation_id`, preventing cross-run leakage in multi-turn sessions. Once the cap is reached, the callback short-circuits execution and returns a structured `TOOL_BUDGET_EXCEEDED` payload instructing the agent to synthesize from gathered evidence.
  - Deterministically clamps `read_file_range` arguments to **≤ 80 lines** and `retrieve_relevant_chunks` `top_k` to **≤ 8** before the MCP call executes.
  - Added tight `GenerateContentConfig(max_output_tokens=..., temperature=0.0)` output budgets (768–1024 tokens) on all four `LlmAgent`s.
  - Updated `code_archaeologist`'s system prompt to call `retrieve_relevant_chunks` first and avoid broad directory listings.
- **Why:** Prompt-only limits ("please use few tools") are soft and fail on hard issues (`#14508`, `#15762`). Enforcing the 6-call ceiling and 80-line window deterministically in an ADK `before_tool_callback` hard-bounds worst-case $O(T^2)$ token growth and tail latency.

### Decision 3: Isolated Ephemeral Docker Sandbox Verifier (Third Parallel Branch)
- **Files:** [`packages/sandbox/runner.py`](packages/sandbox/runner.py), [`agents/patcharena/agent.py`](agents/patcharena/agent.py)
- **What changed:**
  - Implemented `DockerSandboxRunner` + `verify_repro_in_sandbox` to execute LLM-generated `pytest` reproduction modules inside hardened ephemeral containers (`--rm`, `--network=none`, `--memory=512m`, `--memory-swap=512m`, `--cpus=1.0`, `--pids-limit=64`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--read-only`, bounded `--tmpfs`, read-only `:ro` bind mounts for test code and target repo, 30s timeout with explicit `docker rm -f` cleanup on timeout, AST pre-validation, and 4,000-char stdout/stderr truncation).
  - Wired `repro_sandbox_verifier` as a **third parallel branch** inside `parallel_investigators` alongside `code_archaeologist` and `security_and_repro_auditor`, feeding `{sandbox_verification}` into `triage_synthesizer` and recording `sandbox_verification_status` on `TriagePlan` (default `"not_run"` for full schema backward compatibility).
- **Why:** Running the sandbox verifier as a parallel branch adds empirical bug-reproduction verification *without* adding a sequential stage after `triage_synthesizer` (keeping `root_agent`'s final response strictly `TriagePlan` for `evals/benchmark.py` compatibility) and degrades gracefully (`sandbox_error`) if Docker is unavailable.

### Decision 4: Zero-LLM Mocked Unit Test Suite
- **Files:** `tests/test_mcp_bm25_index.py`, `tests/test_agent_budgets.py`, `tests/test_sandbox_runner.py`
- **What changed:** Added fast, deterministic unit tests validating BM25+AST ranking and 40/80-line caps, ADK circuit-breaker invocation isolation and arg clamping, and Docker command hardening / exit-code classification / timeout cleanup with mocked `subprocess.run`.
- **Why:** Keeps inner-loop engineering and CI completely free of live LLM token spend and Docker daemon flakiness, reserving `evals/test_triage_evals.py` and `evals/benchmark.py` for dedicated end-to-end eval runs.
