from types import SimpleNamespace

from agents.patcharena.agent import (
    MAX_MCP_TOOL_CALLS,
    MAX_READ_FILE_LINES,
    MAX_RETRIEVE_TOP_K,
    TriagePlan,
    code_archaeologist,
    make_tool_budget_callback,
    parallel_investigators,
    repo_mcp_toolset,
    repro_sandbox_verifier,
    root_agent,
    security_and_repro_auditor,
    triage_synthesizer,
)


def _fake_tool(name: str) -> SimpleNamespace:
    return SimpleNamespace(name=name)


def _fake_context(invocation_id: str = "inv-1", state: dict | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        invocation_id=invocation_id,
        state={} if state is None else state,
    )


def test_circuit_breaker_enforces_max_6_mcp_calls():
    cb = make_tool_budget_callback(max_calls=MAX_MCP_TOOL_CALLS)
    ctx = _fake_context("inv-budget")
    tool = _fake_tool("retrieve_relevant_chunks")

    for i in range(MAX_MCP_TOOL_CALLS):
        res = cb(tool, {"query": f"q{i}"}, ctx)
        assert res is None
        assert ctx.state["mcp_tool_calls:inv-budget"] == i + 1

    # 7th call must trip the circuit breaker and return a structured stop payload.
    blocked = cb(tool, {"query": "q_over"}, ctx)
    assert blocked is not None
    assert blocked["error"] == "TOOL_BUDGET_EXCEEDED"
    assert blocked["calls_used"] == MAX_MCP_TOOL_CALLS
    assert blocked["max_calls"] == MAX_MCP_TOOL_CALLS
    assert blocked["blocked_tool"] == "retrieve_relevant_chunks"
    assert ctx.state["mcp_tool_calls:inv-budget"] == MAX_MCP_TOOL_CALLS


def test_circuit_breaker_isolates_distinct_invocations():
    cb = make_tool_budget_callback(max_calls=2)
    shared_state: dict = {}
    tool = _fake_tool("search_code")

    ctx1 = _fake_context("inv-a", shared_state)
    assert cb(tool, {"query": "a"}, ctx1) is None
    assert cb(tool, {"query": "b"}, ctx1) is None
    assert cb(tool, {"query": "c"}, ctx1)["error"] == "TOOL_BUDGET_EXCEEDED"

    # New invocation in same session gets a fresh budget.
    ctx2 = _fake_context("inv-b", shared_state)
    assert cb(tool, {"query": "d"}, ctx2) is None
    assert shared_state["mcp_tool_calls:inv-b"] == 1


def test_callback_caps_read_file_range_to_80_lines_and_top_k():
    cb = make_tool_budget_callback(max_calls=6, max_read_lines=MAX_READ_FILE_LINES)
    ctx = _fake_context("inv-cap")

    # Excessive range clamped to [10, 89] (80 lines inclusive).
    args1 = {"path": "fastapi/routing.py", "start_line": 10, "end_line": 500}
    assert cb(_fake_tool("read_file_range"), args1, ctx) is None
    assert args1["start_line"] == 10
    assert args1["end_line"] == 10 + MAX_READ_FILE_LINES - 1

    # Missing end_line defaults to start + 79; invalid start_line < 1 clamped to 1.
    args2 = {"path": "fastapi/routing.py", "start_line": -5}
    assert cb(_fake_tool("read_file_range"), args2, ctx) is None
    assert args2["start_line"] == 1
    assert args2["end_line"] == MAX_READ_FILE_LINES

    # Inverted end_line < start_line clamped up to start_line.
    args3 = {"path": "fastapi/routing.py", "start_line": 50, "end_line": 20}
    assert cb(_fake_tool("read_file_range"), args3, ctx) is None
    assert args3["start_line"] == 50
    assert args3["end_line"] == 50

    # retrieve_relevant_chunks top_k clamped to MAX_RETRIEVE_TOP_K.
    args4 = {"query": "APIRoute", "top_k": 50}
    assert cb(_fake_tool("retrieve_relevant_chunks"), args4, ctx) is None
    assert args4["top_k"] == MAX_RETRIEVE_TOP_K


def test_agent_architecture_budgets_and_wiring():
    assert "retrieve_relevant_chunks" in repo_mcp_toolset.tool_filter
    assert "read_file_range" in repo_mcp_toolset.tool_filter

    assert code_archaeologist.before_tool_callback is not None
    assert "retrieve_relevant_chunks" in code_archaeologist.instruction
    assert "80 lines" in code_archaeologist.instruction

    # Verify tight output token budgets on every LlmAgent.
    for agent in (
        code_archaeologist,
        security_and_repro_auditor,
        repro_sandbox_verifier,
        triage_synthesizer,
    ):
        cfg = agent.generate_content_config
        assert cfg is not None
        assert cfg.max_output_tokens is not None
        assert cfg.max_output_tokens <= 1024

    # Verify 3 parallel branches feeding triage_synthesizer in root_agent.
    assert [a.name for a in parallel_investigators.sub_agents] == [
        "code_archaeologist",
        "security_and_repro_auditor",
        "repro_sandbox_verifier",
    ]
    assert [a.name for a in root_agent.sub_agents] == [
        "parallel_investigators",
        "triage_synthesizer",
    ]
    assert triage_synthesizer.output_schema is TriagePlan


def test_triage_plan_backward_compatible_schema():
    plan = TriagePlan(
        severity="high",
        injection_risk_detected=True,
        suspected_files=["fastapi/routing.py"],
        root_cause_hypothesis="splitext misclassifies dotted segments",
        minimal_repro_steps=["GET /users/john.doe with Accept: text/html"],
        proposed_fix_strategy="Check Accept header before extension heuristic",
        confidence=0.95,
    )
    assert plan.sandbox_verification_status == "not_run"
