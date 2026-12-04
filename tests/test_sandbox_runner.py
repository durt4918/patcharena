import subprocess
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from pydantic import ValidationError

from packages.sandbox.runner import (
    DockerSandboxRunner,
    MAX_OUTPUT_CHARS,
    SandboxConfig,
    build_docker_command,
    validate_repro_test_code,
    verify_repro_in_sandbox,
)

VALID_REPRO_TEST = """\
def test_repro_bug():
    assert 1 + 1 == 3, "Expected bug reproduction failure"
"""


def test_validate_repro_test_code():
    assert validate_repro_test_code(VALID_REPRO_TEST) is None
    assert validate_repro_test_code("class TestBug:\n    def test_case(self): assert False\n") is None

    assert validate_repro_test_code("") is not None
    assert validate_repro_test_code("def helper():\n    return 1\n") is not None
    assert validate_repro_test_code("def test_broken(:\n    pass\n") is not None
    assert validate_repro_test_code("def test_huge():\n    x = '" + ("a" * 25_000) + "'\n") is not None


def test_build_docker_command_security_hardening(tmp_path: Path):
    test_dir = tmp_path / "repro"
    test_dir.mkdir()
    repo_dir = tmp_path / "repo"
    repo_dir.mkdir()

    cfg = SandboxConfig(
        image="python:3.12-slim",
        memory_limit="256m",
        cpu_limit="0.5",
        pids_limit=32,
        timeout_seconds=30,
        network_mode="none",
        read_only_root=True,
        repo_path=repo_dir,
    )
    cmd = build_docker_command(test_dir, cfg, container_name="patcharena-repro-abc")

    assert cmd[:4] == ["docker", "run", "--rm", "--init"]
    assert "--user=65534:65534" in cmd
    assert "--network=none" in cmd
    assert "--memory=256m" in cmd
    assert "--memory-swap=256m" in cmd
    assert "--cpus=0.5" in cmd
    assert "--pids-limit=32" in cmd
    assert "--cap-drop=ALL" in cmd
    assert "--security-opt=no-new-privileges" in cmd
    assert "--read-only" in cmd
    assert f"{test_dir.resolve()}:/workspace/repro:ro" in cmd
    assert f"{repo_dir.resolve()}:/workspace/repo:ro" in cmd
    assert "pytest" in cmd
    assert "/workspace/repro/test_repro.py" in cmd


@patch("packages.sandbox.runner.subprocess.run")
def test_run_pytest_repro_classifies_reproduced_exit_code_1(mock_run: MagicMock, tmp_path: Path):
    mock_run.return_value = subprocess.CompletedProcess(
        args=["docker", "run"],
        returncode=1,
        stdout="1 failed in 0.12s\nAssertionError: Expected bug reproduction failure",
        stderr="",
    )
    runner = DockerSandboxRunner(SandboxConfig(repo_path=tmp_path, timeout_seconds=30))
    res = runner.run_pytest_repro(VALID_REPRO_TEST)

    assert res.status == "reproduced"
    assert res.reproduced is True
    assert res.exit_code == 1
    assert res.timed_out is False
    assert "AssertionError" in res.stdout

    mock_run.assert_called_once()
    call_kwargs = mock_run.call_args.kwargs
    assert call_kwargs["timeout"] == 30
    assert call_kwargs["capture_output"] is True
    assert call_kwargs["check"] is False


@patch("packages.sandbox.runner.subprocess.run")
def test_run_pytest_repro_passed_unexpectedly_exit_code_0(mock_run: MagicMock):
    mock_run.return_value = subprocess.CompletedProcess(
        args=["docker", "run"],
        returncode=0,
        stdout="1 passed in 0.05s",
        stderr="",
    )
    runner = DockerSandboxRunner(SandboxConfig(repo_path=None))
    res = runner.run_pytest_repro(VALID_REPRO_TEST)

    assert res.status == "passed_unexpectedly"
    assert res.reproduced is False
    assert res.exit_code == 0


@patch("packages.sandbox.runner.subprocess.run")
def test_run_pytest_repro_handles_timeout_and_cleans_up_container(mock_run: MagicMock):
    timeout_exc = subprocess.TimeoutExpired(
        cmd=["docker", "run"],
        timeout=30,
        output=b"collecting ...",
        stderr=b"hung",
    )
    cleanup_result = subprocess.CompletedProcess(args=["docker", "rm", "-f"], returncode=0, stdout="", stderr="")
    mock_run.side_effect = [timeout_exc, cleanup_result]

    runner = DockerSandboxRunner(SandboxConfig(timeout_seconds=30, repo_path=None))
    res = runner.run_pytest_repro(VALID_REPRO_TEST)

    assert res.status == "timeout"
    assert res.timed_out is True
    assert res.reproduced is False
    assert res.exit_code is None
    assert "collecting" in res.stdout

    # Second subprocess.run call must force-remove the timed-out container.
    assert mock_run.call_count == 2
    cleanup_cmd = mock_run.call_args_list[1].args[0]
    assert cleanup_cmd[:3] == ["docker", "rm", "-f"]
    assert cleanup_cmd[3].startswith("patcharena-repro-")


@patch("packages.sandbox.runner.subprocess.run")
def test_run_pytest_repro_handles_missing_docker_and_collection_errors(mock_run: MagicMock):
    mock_run.side_effect = FileNotFoundError("docker")
    runner = DockerSandboxRunner(SandboxConfig(repo_path=None))
    res = runner.run_pytest_repro(VALID_REPRO_TEST)

    assert res.status == "sandbox_error"
    assert res.reproduced is False
    assert "Docker binary not found" in res.stderr

    # Exit code 2 (pytest collection/import error) -> sandbox_error, not reproduced.
    mock_run.side_effect = None
    mock_run.return_value = subprocess.CompletedProcess(
        args=["docker", "run"],
        returncode=2,
        stdout="",
        stderr="ModuleNotFoundError: No module named 'fastapi'",
    )
    res2 = runner.run_pytest_repro(VALID_REPRO_TEST)
    assert res2.status == "sandbox_error"
    assert res2.reproduced is False
    assert res2.exit_code == 2


@patch("packages.sandbox.runner.subprocess.run")
def test_run_pytest_repro_skips_docker_on_invalid_test_and_truncates_output(mock_run: MagicMock):
    runner = DockerSandboxRunner(SandboxConfig(repo_path=None))
    bad = runner.run_pytest_repro("def not_valid(:\n")
    assert bad.status == "invalid_test"
    assert bad.reproduced is False
    mock_run.assert_not_called()

    mock_run.return_value = subprocess.CompletedProcess(
        args=["docker", "run"],
        returncode=1,
        stdout="X" * (MAX_OUTPUT_CHARS + 500),
        stderr="E" * (MAX_OUTPUT_CHARS + 500),
    )
    res = runner.run_pytest_repro(VALID_REPRO_TEST)
    assert res.status == "reproduced"
    assert "truncated 500 chars" in res.stdout
    assert "truncated 500 chars" in res.stderr


@patch("packages.sandbox.runner.subprocess.run")
def test_verify_repro_in_sandbox_tool_wrapper(mock_run: MagicMock):
    mock_run.return_value = subprocess.CompletedProcess(
        args=["docker", "run"],
        returncode=1,
        stdout="1 failed",
        stderr="",
    )
    payload = verify_repro_in_sandbox(VALID_REPRO_TEST)
    assert isinstance(payload, dict)
    assert payload["status"] == "reproduced"
    assert payload["reproduced"] is True
    assert "command" not in payload


def test_sandbox_config_rejects_unsafe_parameters():
    with pytest.raises(ValidationError):
        SandboxConfig(image="--privileged")
    with pytest.raises(ValidationError):
        SandboxConfig(network_mode="host")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        SandboxConfig(memory_limit="512m; rm -rf /")
    with pytest.raises(ValidationError):
        SandboxConfig(cpu_limit="999")


@patch("packages.sandbox.runner.subprocess.run")
def test_run_pytest_repro_cleans_up_container_on_interrupt_and_docker_daemon_error(
    mock_run: MagicMock,
):
    cleanup_ok = subprocess.CompletedProcess(
        args=["docker", "rm", "-f"], returncode=0, stdout="", stderr=""
    )
    mock_run.side_effect = [KeyboardInterrupt(), cleanup_ok]

    runner = DockerSandboxRunner(SandboxConfig(repo_path=None))
    with pytest.raises(KeyboardInterrupt):
        runner.run_pytest_repro(VALID_REPRO_TEST)

    assert mock_run.call_count == 2
    assert mock_run.call_args_list[1].args[0][:3] == ["docker", "rm", "-f"]

    # Docker CLI error code >= 125 also triggers defensive container cleanup.
    mock_run.reset_mock()
    mock_run.side_effect = [
        subprocess.CompletedProcess(
            args=["docker", "run"], returncode=125, stdout="", stderr="daemon error"
        ),
        cleanup_ok,
    ]
    res = runner.run_pytest_repro(VALID_REPRO_TEST)
    assert res.status == "sandbox_error"
    assert mock_run.call_count == 2
    assert mock_run.call_args_list[1].args[0][:3] == ["docker", "rm", "-f"]

