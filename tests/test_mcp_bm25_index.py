from pathlib import Path
import textwrap

import pytest

from packages.mcp_repo_server.server import (
    BM25ASTIndex,
    MAX_CHUNK_LINES,
    MAX_READ_FILE_LINES,
    REPO_ROOT,
    _safe_resolve,
    format_trimmed_snippet,
    get_symbol_index,
    read_file_range,
    retrieve_relevant_chunks,
    tokenize_code,
)


def test_tokenize_code_splits_snake_and_camel_case():
    tokens = tokenize_code("APIRoute serialize_response OTEL_EXPORTER_OTLP_ENDPOINT")
    assert "apiroute" in tokens
    assert "api" in tokens
    assert "route" in tokens
    assert "serialize_response" in tokens
    assert "serialize" in tokens
    assert "response" in tokens
    assert "otel" in tokens
    assert "endpoint" in tokens


def test_format_trimmed_snippet_enforces_max_40_lines():
    lines = [f"x_{i} = {i}" for i in range(1, 101)]
    snippet, truncated = format_trimmed_snippet(lines, 1, 100, max_lines=MAX_CHUNK_LINES)
    assert truncated is True
    rendered = snippet.splitlines()
    assert len(rendered) == MAX_CHUNK_LINES
    assert rendered[0] == "1: x_1 = 1"
    assert "omitted" in rendered[-1]

    short_snippet, short_truncated = format_trimmed_snippet(lines, 5, 10, max_lines=MAX_CHUNK_LINES)
    assert short_truncated is False
    assert len(short_snippet.splitlines()) == 6
    assert short_snippet.splitlines()[0] == "5: x_5 = 5"


def test_bm25_ast_index_builds_and_ranks_symbols(tmp_path: Path):
    pkg = tmp_path / "pkg"
    pkg.mkdir()

    # Large function (> 40 lines) to verify chunk trimming.
    long_body = "\n".join(f"        total += {i}" for i in range(55))
    routing_src = (
        'class APIRouter:\n'
        '    """Routes incoming HTTP requests."""\n\n'
        '    def include_router(self, prefix: str = "") -> int:\n'
        '        """Validate prefix and path cannot be both empty."""\n'
        '        total = 0\n'
        f'{long_body}\n'
        '        return total\n\n\n'
        'def _is_frontend_navigation_request(path: str, accept: str) -> bool:\n'
        '    """Check splitext and text/html accept header."""\n'
        '    return "text/html" in accept\n'
    )
    (pkg / "routing.py").write_text(routing_src, encoding="utf-8")

    (pkg / "telemetry.py").write_text(
        textwrap.dedent(
            """\
            def configure_otel_exporter(endpoint: str) -> bool:
                \"\"\"Configure OTEL_EXPORTER_OTLP_ENDPOINT auto_configure.\"\"\"
                return bool(endpoint)
            """
        ),
        encoding="utf-8",
    )

    # Syntax-error file should not crash index construction.
    (pkg / "broken.py").write_text("def oops(:\n    pass\n", encoding="utf-8")

    # Ignored directory should not be indexed.
    ignored = tmp_path / "docs_src"
    ignored.mkdir()
    (ignored / "tutorial.py").write_text("def include_router(): pass\n", encoding="utf-8")

    index = BM25ASTIndex.build(tmp_path)
    assert len(index.chunks) >= 4
    assert all(not c.path.startswith("docs_src/") for c in index.chunks)

    hits = index.search("prefix and path cannot be both empty include_router", top_k=3)
    assert hits
    top = hits[0]
    assert top["path"] == "pkg/routing.py"
    assert top["symbol"] == "APIRouter.include_router"
    assert top["kind"] == "method"
    assert top["truncated"] is True
    assert len(top["snippet"].splitlines()) <= MAX_CHUNK_LINES
    assert top["end_line"] > top["start_line"]

    nav_hits = index.search("_is_frontend_navigation_request splitext accept", top_k=2)
    assert nav_hits[0]["symbol"] == "_is_frontend_navigation_request"
    assert nav_hits[0]["truncated"] is False

    otel_hits = index.search("OTEL_EXPORTER_OTLP_ENDPOINT auto_configure", top_k=2)
    assert otel_hits[0]["path"] == "pkg/telemetry.py"
    assert otel_hits[0]["symbol"] == "configure_otel_exporter"

    assert index.search("   ", top_k=5) == []
    assert index.search("nonexistent_zzzyyyxxx_token", top_k=5) == []
    assert index.search("include_router", top_k=0) == []


@pytest.mark.skipif(not REPO_ROOT.exists(), reason=".repos/fastapi not present")
def test_startup_fastapi_index_and_read_file_range_cap():
    idx = get_symbol_index()
    assert len(idx.chunks) > 100

    results = retrieve_relevant_chunks(
        "_is_frontend_navigation_request fallback index.html splitext", top_k=6
    )
    assert 1 <= len(results) <= 6
    assert any(
        r["path"] == "fastapi/routing.py"
        and r["symbol"] == "_is_frontend_navigation_request"
        for r in results
    )
    for chunk in results:
        assert (REPO_ROOT / chunk["path"]).is_file()
        assert chunk["start_line"] >= 1
        assert chunk["end_line"] >= chunk["start_line"]
        assert len(chunk["snippet"].splitlines()) <= MAX_CHUNK_LINES

    # Verify read_file_range caps output strictly to 80 lines.
    content = read_file_range("fastapi/routing.py", start_line=1, end_line=500)
    assert len(content.splitlines()) == MAX_READ_FILE_LINES

    # Verify path traversal is still blocked.
    with pytest.raises(ValueError, match="Path traversal blocked"):
        read_file_range("../../pyproject.toml", start_line=1, end_line=10)


def test_symlink_and_path_traversal_hardening(tmp_path: Path):
    repo = tmp_path / "repo"
    repo.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    secret_file = outside / "secret.py"
    secret_file.write_text("def leaked_secret(): return 'TOP_SECRET'\n", encoding="utf-8")

    legit_dir = repo / "pkg"
    legit_dir.mkdir()
    (legit_dir / "safe.py").write_text("def safe_fn(): return 1\n", encoding="utf-8")

    # Plant both a symlinked file and a symlinked directory inside repo pointing outside!
    (legit_dir / "evil_file.py").symlink_to(secret_file)
    (legit_dir / "evil_dir").symlink_to(outside)

    # 1. Index builder must never follow symlinks or index leaked_secret.
    idx = BM25ASTIndex.build(repo)
    symbols = [c.symbol for c in idx.chunks]
    assert "safe_fn" in symbols
    assert "leaked_secret" not in symbols

    # 2. _safe_resolve must block symlink files, symlink dirs, absolute paths, and NUL bytes.
    with pytest.raises(ValueError):
        _safe_resolve("pkg/evil_file.py", root=repo)
    with pytest.raises(ValueError):
        _safe_resolve("pkg/evil_dir/secret.py", root=repo)
    with pytest.raises(ValueError):
        _safe_resolve("/etc/passwd", root=repo)
    with pytest.raises(ValueError):
        _safe_resolve("pkg/safe.py\x00.txt", root=repo)


def test_read_file_range_cap_and_traversal_on_tmp_repo(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Runs unconditionally in CI even when `.repos/fastapi` is not checked out."""
    import packages.mcp_repo_server.server as mcp_server

    pkg = tmp_path / "pkg"
    pkg.mkdir()
    (pkg / "big.py").write_text(
        "\n".join(f"line_{i} = {i}" for i in range(1, 201)),
        encoding="utf-8",
    )
    monkeypatch.setattr(mcp_server, "REPO_ROOT", tmp_path.resolve())

    bounded = mcp_server.read_file_range("pkg/big.py", start_line=1, end_line=200)
    rendered = bounded.splitlines()
    assert len(rendered) == MAX_READ_FILE_LINES
    assert rendered[0] == "1: line_1 = 1"
    assert rendered[-1] == f"{MAX_READ_FILE_LINES}: line_{MAX_READ_FILE_LINES} = {MAX_READ_FILE_LINES}"

    with pytest.raises(ValueError, match="Path traversal blocked"):
        mcp_server.read_file_range("../../pyproject.toml", start_line=1, end_line=10)


