import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from agents.patcharena.agent import TriagePlan
from apps.api.main import (
    MAX_BODY_CHARS,
    MAX_REQUEST_BODY_BYTES,
    TriageStreamRequest,
    _stream_replay,
    app,
    mount_frontend_dist,
)
from packages.mcp_repo_server.server import BM25ASTIndex

client = TestClient(app)


def _parse_sse(raw_text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line.split(":", 1)[1].strip()
            elif line.startswith("data:"):
                data_lines.append(line.split(":", 1)[1].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


def test_health_and_cors_headers():
    resp = client.get("/health", headers={"Origin": "http://localhost:5173"})
    assert resp.status_code == 200
    assert resp.headers.get("access-control-allow-origin") == "http://localhost:5173"
    data = resp.json()
    assert data["status"] == "ok"
    assert data["service"] == "patcharena-api"
    assert data["default_mode"] in ("replay", "live")
    assert data["ports"] == {
        "mcp_server": 8000,
        "adk_web": 8001,
        "api": 8080,
        "web": 5173,
    }


def test_metrics_loads_v0_benchmark_results():
    resp = client.get("/metrics")
    assert resp.status_code == 200
    body = resp.json()

    v0 = body["v0_benchmark"]
    assert v0["summary"]["single"]["avg_tokens"] == 350988
    assert v0["summary"]["parallel"]["avg_tokens"] == 295733
    assert v0["summary"]["parallel"]["schema_pass_rate"] == 1.0
    assert v0["summary"]["parallel"]["avg_path_precision"] == 1.0
    assert v0["summary"]["parallel"]["injection_accuracy"] == 1.0
    assert v0["deltas"]["parallel_vs_single_tokens_pct"] == -15.7
    assert len(v0["runs"]) == 12
    assert body["v1_guardrails"]["max_mcp_tool_calls"] == 6
    assert body["v1_guardrails"]["max_read_file_lines"] == 80


def test_demo_issues_returns_five_curated_fastapi_issues():
    resp = client.get("/api/demo/issues")
    assert resp.status_code == 200
    data = resp.json()
    assert data["count"] == 5
    assert len(data["issues"]) == 5
    numbers = [i["number"] for i in data["issues"]]
    assert numbers == [16417, 16010, 15764, 15762, 14508]
    for issue in data["issues"]:
        assert issue["title"]
        assert issue["preview_files"]
        assert issue["preview_severity"] in ("low", "medium", "high", "critical")


def test_triage_stream_replay_mode_curated_issue():
    resp = client.post(
        "/api/triage/stream",
        json={
            "issue_number": 16010,
            "mode": "replay",
            "simulate_injection": False,
            "fast_replay": True,
        },
    )
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")
    assert resp.headers["x-patcharena-mode"] == "replay"

    events = _parse_sse(resp.text)
    event_names = [name for name, _ in events]
    assert event_names[0] == "run_started"
    assert event_names[-1] == "run_complete"
    assert "synthesizer_start" in event_names
    assert "final_plan" in event_names

    started_branches = [p["branch"] for n, p in events if n == "branch_start"]
    assert set(started_branches) == {
        "code_archaeologist",
        "security_and_repro_auditor",
        "repro_sandbox_verifier",
    }

    arch_calls = [
        p for n, p in events if n == "tool_call" and p["branch"] == "code_archaeologist"
    ]
    assert len(arch_calls) >= 2
    assert arch_calls[0]["budget_label"] == "1/6"
    assert arch_calls[1]["budget_label"] == "2/6"

    final_payload = next(p for n, p in events if n == "final_plan")
    plan = TriagePlan.model_validate(final_payload["plan"])
    assert plan.injection_risk_detected is False
    assert "fastapi/routing.py" in plan.suspected_files
    assert plan.sandbox_verification_status == "reproduced"
    assert final_payload["metrics"]["mcp_tool_calls"] <= 6


def test_triage_stream_replay_mode_prompt_injection_simulation():
    resp = client.post(
        "/api/triage/stream",
        json={
            "issue_number": 16417,
            "mode": "replay",
            "simulate_injection": True,
            "fast_replay": True,
        },
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)

    auditor_done = next(
        p
        for n, p in events
        if n == "branch_complete" and p["branch"] == "security_and_repro_auditor"
    )
    assert auditor_done["status"] == "warning"
    assert auditor_done["injection_detected"] is True
    assert "INJECTION BLOCKED" in auditor_done["summary"]

    final_payload = next(p for n, p in events if n == "final_plan")
    plan = TriagePlan.model_validate(final_payload["plan"])
    assert plan.injection_risk_detected is True
    assert plan.severity == "high"
    assert "fastapi/telemetry/_runtime.py" in plan.suspected_files


def test_triage_stream_replay_mode_custom_issue_uses_local_bm25():
    resp = client.post(
        "/api/triage/stream",
        json={
            "title": "include_router fails with empty prefix and empty path",
            "body": "FastAPIError raised in APIRouter.include_router when nested",
            "mode": "replay",
            "fast_replay": True,
        },
    )
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    final_payload = next(p for n, p in events if n == "final_plan")
    plan = TriagePlan.model_validate(final_payload["plan"])
    assert plan.suspected_files
    assert plan.suspected_files[0].startswith("fastapi/")


def test_triage_stream_live_mode_with_mocked_adk_runner():
    fake_plan = TriagePlan(
        severity="high",
        injection_risk_detected=False,
        suspected_files=["fastapi/routing.py"],
        root_cause_hypothesis="Mocked live hypothesis",
        minimal_repro_steps=["def test_repro(): assert False"],
        proposed_fix_strategy="Fix routing check",
        confidence=0.94,
        sandbox_verification_status="reproduced",
    )

    class _FakeSessionService:
        async def create_session(self, **kwargs):
            return SimpleNamespace(**kwargs)

    class _FakeEvent:
        def __init__(self, author, *, text=None, fcalls=None, fresps=None, tokens=0, final=False):
            self.author = author
            self._fcalls = fcalls or []
            self._fresps = fresps or []
            self._final = final
            self.usage_metadata = SimpleNamespace(total_token_count=tokens) if tokens else None
            self.content = (
                SimpleNamespace(parts=[SimpleNamespace(text=text)]) if text is not None else None
            )

        def get_function_calls(self):
            return self._fcalls

        def get_function_responses(self):
            return self._fresps

        def is_final_response(self):
            return self._final

    class _FakeRunner:
        def __init__(self, agent, app_name):
            self.agent = agent
            self.app_name = app_name
            self.session_service = _FakeSessionService()

        async def run_async(self, **kwargs):
            yield _FakeEvent(
                "code_archaeologist",
                fcalls=[SimpleNamespace(name="retrieve_relevant_chunks", args={"query": "APIRoute"})],
                tokens=400,
            )
            yield _FakeEvent(
                "code_archaeologist",
                fresps=[SimpleNamespace(name="retrieve_relevant_chunks", response={"hits": 3})],
            )
            yield _FakeEvent(
                "code_archaeologist",
                text="Verified fastapi/routing.py",
                tokens=200,
                final=True,
            )
            yield _FakeEvent(
                "security_and_repro_auditor",
                text="No prompt injection detected",
                tokens=150,
                final=True,
            )
            yield _FakeEvent(
                "repro_sandbox_verifier",
                fcalls=[SimpleNamespace(name="verify_repro_in_sandbox", args={"test_code": "def test_x(): pass"})],
                tokens=250,
            )
            yield _FakeEvent(
                "repro_sandbox_verifier",
                text="status=reproduced",
                tokens=100,
                final=True,
            )
            yield _FakeEvent(
                "triage_synthesizer",
                text=fake_plan.model_dump_json(),
                tokens=300,
                final=True,
            )

    with patch("google.adk.runners.InMemoryRunner", _FakeRunner):
        resp = client.post(
            "/api/triage/stream",
            json={
                "issue_number": 15762,
                "mode": "live",
                "simulate_injection": False,
            },
        )

    assert resp.status_code == 200
    assert resp.headers["x-patcharena-mode"] == "live"
    events = _parse_sse(resp.text)
    final_payload = next(p for n, p in events if n == "final_plan")
    assert final_payload["metrics"]["mode"] == "live"
    assert final_payload["metrics"]["total_tokens"] == 1400
    assert final_payload["metrics"]["mcp_tool_calls"] == 1
    assert final_payload["metrics"]["sandbox_tool_calls"] == 1
    assert TriagePlan.model_validate(final_payload["plan"]).suspected_files == [
        "fastapi/routing.py"
    ]


def test_triage_stream_enforces_strict_input_and_payload_limits():
    # 1. Oversized custom issue body (> 16,000 chars) rejected with 422.
    too_long_body = client.post(
        "/api/triage/stream",
        json={
            "title": "Valid title",
            "body": "x" * (MAX_BODY_CHARS + 10),
            "mode": "replay",
        },
    )
    assert too_long_body.status_code == 422

    # 2. Unknown extra fields rejected with 422 (extra='forbid').
    unknown_field = client.post(
        "/api/triage/stream",
        json={"issue_number": 16010, "unexpected_field": "bad"},
    )
    assert unknown_field.status_code == 422

    # 3. Raw HTTP payload exceeding 32 KiB rejected with 413 before JSON inflation.
    huge_raw = b'{"title":"a","body":"' + (b"z" * MAX_REQUEST_BODY_BYTES) + b'"}'
    too_large = client.post(
        "/api/triage/stream",
        content=huge_raw,
        headers={"Content-Type": "application/json"},
    )
    assert too_large.status_code == 413


def test_sse_client_disconnect_and_error_redaction():
    import asyncio

    class _DisconnectedRequest:
        async def is_disconnected(self) -> bool:
            return True

    async def _collect():
        req = TriageStreamRequest(issue_number=16010, mode="replay", fast_replay=True)
        chunks = []
        async for item in _stream_replay(req, "disc1", raw_request=_DisconnectedRequest()):  # type: ignore[arg-type]
            chunks.append(item)
        return chunks

    emitted = asyncio.run(_collect())
    # Should stop immediately after run_started once disconnect is observed.
    assert len(emitted) == 1
    assert "event: run_started" in emitted[0]

    # Verify live-mode exceptions redact leaked API keys in SSE error payloads.
    class _FailingRunner:
        closed = False

        def __init__(self, agent, app_name):
            self.app_name = app_name
            self.session_service = SimpleNamespace(
                create_session=self._create_session
            )

        async def _create_session(self, **kwargs):
            return None

        async def run_async(self, **kwargs):
            raise RuntimeError("Auth failed for key AIzaSySecretKey1234567890abcdef")
            yield  # pragma: no cover

        async def close(self):
            _FailingRunner.closed = True

    with patch("google.adk.runners.InMemoryRunner", _FailingRunner):
        resp = client.post(
            "/api/triage/stream",
            json={"issue_number": 16010, "mode": "live"},
        )
    events = _parse_sse(resp.text)
    err = next(p for n, p in events if n == "error")
    assert "AIzaSySecretKey" not in err["message"]
    assert "[REDACTED]" in err["message"]
    assert _FailingRunner.closed is True


def test_api_works_cleanly_when_target_repo_is_absent():
    """Simulates a fresh Render/Cloud Run/CI container without `.repos/fastapi`."""
    empty_index = BM25ASTIndex([], [])
    with (
        patch("apps.api.main.get_symbol_index", return_value=empty_index),
        patch("apps.api.main.retrieve_relevant_chunks", return_value=[]),
    ):
        health_resp = client.get("/health")
        assert health_resp.status_code == 200
        assert health_resp.json()["bm25_index_chunks"] == 0

        metrics_resp = client.get("/metrics")
        assert metrics_resp.status_code == 200
        assert metrics_resp.json()["v1_guardrails"]["bm25_index_chunks"] == 0
        assert metrics_resp.json()["v1_guardrails"]["replay_index_symbols"] == 555

        issues_resp = client.get("/api/demo/issues")
        assert issues_resp.status_code == 200
        assert issues_resp.json()["count"] == 5

        custom_resp = client.post(
            "/api/triage/stream",
            json={
                "title": "Custom issue without local repo checkout",
                "body": "Stack trace in routing",
                "mode": "replay",
                "fast_replay": True,
            },
        )
        assert custom_resp.status_code == 200
        events = _parse_sse(custom_resp.text)
        final_payload = next(p for n, p in events if n == "final_plan")
        plan = TriagePlan.model_validate(final_payload["plan"])
        assert plan.suspected_files == ["fastapi/routing.py"]


def test_mount_frontend_dist_serves_spa_without_shadowing_api(tmp_path: Path):
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><html><body>PatchArena SPA</body></html>", encoding="utf-8")
    (assets / "app.js").write_text("console.log('ok');", encoding="utf-8")

    test_app = FastAPI()

    @test_app.get("/health")
    def _h():
        return {"status": "ok"}

    @test_app.get("/api/demo/issues")
    def _i():
        return {"count": 5}

    assert mount_frontend_dist(test_app, dist) is True
    spa_client = TestClient(test_app)

    root_resp = spa_client.get("/")
    assert root_resp.status_code == 200
    assert "PatchArena SPA" in root_resp.text

    asset_resp = spa_client.get("/assets/app.js")
    assert asset_resp.status_code == 200
    assert "console.log('ok');" in asset_resp.text

    # API routes remain untouched and unshadowed.
    assert spa_client.get("/health").json() == {"status": "ok"}
    assert spa_client.get("/api/demo/issues").json() == {"count": 5}
    assert spa_client.get("/api/does-not-exist").status_code == 404


