from __future__ import annotations

import ast
import re
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

DEFAULT_REPO_ROOT = (Path(__file__).resolve().parents[2] / ".repos" / "fastapi").resolve()
MAX_TEST_CODE_CHARS = 20_000
MAX_OUTPUT_CHARS = 4_000

_IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,127}$")
_SIZE_RE = re.compile(r"^[1-9][0-9]{0,5}[kmgKMG]?$")
_CPU_RE = re.compile(r"^(?:0\.[1-9][0-9]?|[1-9][0-9]?(?:\.[0-9]{1,2})?)$")
_CONTAINER_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,62}$")


class SandboxConfig(BaseModel):
    """Hardened container resource and isolation settings for pytest repro execution."""

    model_config = ConfigDict(extra="forbid")

    image: str = Field(default="python:3.12-slim", min_length=1, max_length=128)
    memory_limit: str = Field(default="512m", min_length=1, max_length=16)
    cpu_limit: str = Field(default="1.0", min_length=1, max_length=8)
    pids_limit: int = Field(default=64, ge=8, le=1024)
    timeout_seconds: int = Field(default=30, ge=1, le=120)
    network_mode: Literal["none"] = Field(default="none")
    read_only_root: bool = Field(default=True)
    tmpfs_size: str = Field(default="64m", min_length=1, max_length=16)
    repo_path: Path | None = Field(default=None)

    @field_validator("image")
    @classmethod
    def _validate_image(cls, value: str) -> str:
        if value.startswith("-") or not _IMAGE_RE.match(value):
            raise ValueError(f"Unsafe Docker image reference: {value!r}")
        return value

    @field_validator("memory_limit", "tmpfs_size")
    @classmethod
    def _validate_size(cls, value: str) -> str:
        if not _SIZE_RE.match(value):
            raise ValueError(f"Invalid size limit: {value!r}")
        return value

    @field_validator("cpu_limit")
    @classmethod
    def _validate_cpu(cls, value: str) -> str:
        if not _CPU_RE.match(value):
            raise ValueError(f"Invalid CPU limit: {value!r}")
        return value


class SandboxResult(BaseModel):
    """Structured outcome from running a pytest reproduction test in the Docker sandbox."""

    status: Literal[
        "reproduced",
        "passed_unexpectedly",
        "timeout",
        "sandbox_error",
        "invalid_test",
    ]
    reproduced: bool
    exit_code: int | None = None
    timed_out: bool = False
    stdout: str = ""
    stderr: str = ""
    duration_s: float = 0.0
    command: list[str] = Field(default_factory=list)


def _truncate_output(text: str | bytes | None, limit: int = MAX_OUTPUT_CHARS) -> str:
    if text is None:
        return ""
    if isinstance(text, bytes):
        text = text.decode("utf-8", errors="replace")
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n... [truncated {len(text) - limit} chars]"


def validate_repro_test_code(test_code: str) -> str | None:
    """Validate that generated reproduction code is syntactically valid Python with a pytest test."""
    if not test_code or not test_code.strip():
        return "Reproduction test code is empty."
    if "\x00" in test_code:
        return "Reproduction test contains NUL bytes."
    if len(test_code) > MAX_TEST_CODE_CHARS:
        return f"Reproduction test exceeds max size ({MAX_TEST_CODE_CHARS} chars)."
    try:
        tree = ast.parse(test_code, filename="test_repro.py")
    except SyntaxError as exc:
        return f"Invalid Python syntax in reproduction test: {exc.msg} (line {exc.lineno})."

    has_test = any(
        (
            isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            and node.name.startswith("test_")
        )
        or (isinstance(node, ast.ClassDef) and node.name.startswith("Test"))
        for node in ast.walk(tree)
    )
    if not has_test:
        return "Reproduction test must define at least one `test_*` function or `Test*` class."
    return None


def build_docker_command(
    test_dir: Path,
    config: SandboxConfig,
    *,
    container_name: str,
    repo_path: Path | None = None,
) -> list[str]:
    """Construct a hardened ephemeral `docker run` argv list (no shell interpolation)."""
    if not _CONTAINER_NAME_RE.match(container_name):
        raise ValueError(f"Unsafe container_name: {container_name!r}")

    resolved_test_dir = test_dir.resolve()
    if ":" in str(resolved_test_dir):
        raise ValueError("Test mount path cannot contain ':'")

    cmd: list[str] = [
        "docker",
        "run",
        "--rm",
        "--init",
        "--name",
        container_name,
        "--user=65534:65534",
        f"--network={config.network_mode}",
        f"--memory={config.memory_limit}",
        f"--memory-swap={config.memory_limit}",
        f"--cpus={config.cpu_limit}",
        f"--pids-limit={config.pids_limit}",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
    ]
    if config.read_only_root:
        cmd.append("--read-only")

    cmd.extend(
        [
            "--tmpfs",
            f"/tmp:rw,noexec,nosuid,mode=1777,size={config.tmpfs_size}",
            "-v",
            f"{resolved_test_dir}:/workspace/repro:ro",
        ]
    )

    candidate_repo = repo_path if repo_path is not None else config.repo_path
    if candidate_repo is not None and not candidate_repo.is_symlink():
        resolved_repo = candidate_repo.resolve()
        if resolved_repo.exists() and resolved_repo.is_dir() and ":" not in str(resolved_repo):
            cmd.extend(["-v", f"{resolved_repo}:/workspace/repo:ro"])

    cmd.extend(
        [
            "-w",
            "/workspace/repro",
            "-e",
            "PYTHONPATH=/workspace/repo",
            "-e",
            "PYTHONDONTWRITEBYTECODE=1",
            "-e",
            "HOME=/tmp",
            config.image,
            "pytest",
            "-q",
            "--tb=short",
            "-o",
            "cache_dir=/tmp/pytest_cache",
            "/workspace/repro/test_repro.py",
        ]
    )
    return cmd


class DockerSandboxRunner:
    """Safely executes generated pytest reproductions inside an isolated ephemeral Docker container."""

    def __init__(self, config: SandboxConfig | None = None) -> None:
        self.config = config or SandboxConfig(
            repo_path=DEFAULT_REPO_ROOT if DEFAULT_REPO_ROOT.exists() else None
        )

    def _cleanup_container(self, container_name: str) -> None:
        """Best-effort force removal of a timed-out, cancelled, or orphaned container."""
        if not _CONTAINER_NAME_RE.match(container_name):
            return
        try:
            subprocess.run(
                ["docker", "rm", "-f", container_name],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            pass

    def run_pytest_repro(
        self,
        test_code: str,
        repo_path: Path | None = None,
    ) -> SandboxResult:
        """Run `test_code` with pytest inside an isolated container and classify the result."""
        validation_error = validate_repro_test_code(test_code)
        if validation_error is not None:
            return SandboxResult(
                status="invalid_test",
                reproduced=False,
                stderr=validation_error,
            )

        container_name = f"patcharena-repro-{uuid.uuid4().hex[:12]}"
        t0 = time.perf_counter()
        completed: subprocess.CompletedProcess[str] | None = None
        docker_invoked = False

        with tempfile.TemporaryDirectory(prefix="patcharena_repro_") as tmp_dir:
            test_dir = Path(tmp_dir)
            test_file = test_dir / "test_repro.py"
            test_file.write_text(test_code, encoding="utf-8")
            test_file.chmod(0o644)
            test_dir.chmod(0o755)

            cmd = build_docker_command(
                test_dir=test_dir,
                config=self.config,
                container_name=container_name,
                repo_path=repo_path,
            )

            try:
                docker_invoked = True
                completed = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    timeout=self.config.timeout_seconds,
                    check=False,
                )
            except subprocess.TimeoutExpired as exc:
                elapsed = round(time.perf_counter() - t0, 3)
                return SandboxResult(
                    status="timeout",
                    reproduced=False,
                    exit_code=None,
                    timed_out=True,
                    stdout=_truncate_output(exc.stdout),
                    stderr=_truncate_output(
                        exc.stderr
                        or f"Container timed out after {self.config.timeout_seconds}s."
                    ),
                    duration_s=elapsed,
                    command=cmd,
                )
            except FileNotFoundError:
                docker_invoked = False
                elapsed = round(time.perf_counter() - t0, 3)
                return SandboxResult(
                    status="sandbox_error",
                    reproduced=False,
                    exit_code=None,
                    stderr="Docker binary not found on PATH.",
                    duration_s=elapsed,
                    command=cmd,
                )
            except OSError as exc:
                docker_invoked = False
                elapsed = round(time.perf_counter() - t0, 3)
                return SandboxResult(
                    status="sandbox_error",
                    reproduced=False,
                    exit_code=None,
                    stderr=f"Failed to launch sandbox container: {exc}",
                    duration_s=elapsed,
                    command=cmd,
                )
            finally:
                # Guarantee orphan-container cleanup on timeout, KeyboardInterrupt,
                # asyncio.CancelledError, or docker CLI daemon disconnect (exit code 125+).
                if docker_invoked and (completed is None or completed.returncode >= 125):
                    self._cleanup_container(container_name)

        elapsed = round(time.perf_counter() - t0, 3)
        stdout = _truncate_output(completed.stdout)
        stderr = _truncate_output(completed.stderr)

        # Standard pytest exit codes:
        # 0 = all tests passed (bug was NOT reproduced)
        # 1 = tests collected and failed (bug REPRODUCED!)
        # 2-5 / 125+ = collection/usage/docker error
        if completed.returncode == 1:
            return SandboxResult(
                status="reproduced",
                reproduced=True,
                exit_code=1,
                stdout=stdout,
                stderr=stderr,
                duration_s=elapsed,
                command=cmd,
            )
        if completed.returncode == 0:
            return SandboxResult(
                status="passed_unexpectedly",
                reproduced=False,
                exit_code=0,
                stdout=stdout,
                stderr=stderr,
                duration_s=elapsed,
                command=cmd,
            )

        return SandboxResult(
            status="sandbox_error",
            reproduced=False,
            exit_code=completed.returncode,
            stdout=stdout,
            stderr=stderr,
            duration_s=elapsed,
            command=cmd,
        )


def verify_repro_in_sandbox(test_code: str) -> dict:
    """Run a generated pytest reproduction inside the isolated Docker sandbox.

    Args:
        test_code: Complete Python pytest module containing at least one `test_*` function.

    Returns:
        Structured dictionary with `status`, `reproduced`, `exit_code`, `timed_out`,
        `stdout`, `stderr`, and `duration_s`.
    """
    runner = DockerSandboxRunner()
    result = runner.run_pytest_repro(test_code)
    return result.model_dump(exclude={"command"})
