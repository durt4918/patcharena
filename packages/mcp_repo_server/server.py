from pathlib import Path

try:
    from mcp.server import MCPServer
except ImportError:
    from mcp.server.fastmcp import FastMCP as MCPServer

REPO_ROOT = (Path(__file__).resolve().parents[2] / ".repos" / "fastapi").resolve()
mcp = MCPServer("PatchArena-ReadOnly-Repo")


def _safe_resolve(relative_path: str) -> Path:
    target = (REPO_ROOT / relative_path).resolve()
    if not target.is_relative_to(REPO_ROOT):
        raise ValueError(f"Path traversal blocked: {relative_path}")
    return target


@mcp.tool()
def list_repo_files(subdir: str = "fastapi", max_files: int = 80) -> list[str]:
    """List Python files inside an allowlisted subdirectory of the target repository."""
    base = _safe_resolve(subdir)
    if not base.exists() or not base.is_dir():
        return []
    files = sorted(
        str(p.relative_to(REPO_ROOT))
        for p in base.rglob("*.py")
        if p.is_file()
    )
    return files[: min(max_files, 200)]


@mcp.tool()
def search_code(query: str, subdir: str = "fastapi", max_hits: int = 20) -> list[dict]:
    """Case-insensitive substring search across Python files in the target repository."""
    base = _safe_resolve(subdir)
    if not query.strip() or not base.exists():
        return []
    needle = query.lower()
    hits: list[dict] = []
    for path in sorted(base.rglob("*.py")):
        if not path.is_file():
            continue
        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        for idx, line in enumerate(lines, start=1):
            if needle in line.lower():
                hits.append(
                    {
                        "path": str(path.relative_to(REPO_ROOT)),
                        "line": idx,
                        "snippet": line.strip()[:180],
                    }
                )
                if len(hits) >= min(max_hits, 50):
                    return hits
    return hits


@mcp.tool()
def read_file_range(path: str, start_line: int = 1, end_line: int = 120) -> str:
    """Read a bounded range of lines (max 150 lines) from a file inside the repo."""
    target = _safe_resolve(path)
    if not target.exists() or not target.is_file():
        return f"Error: file not found: {path}"
    start = max(1, start_line)
    end = min(start + 149, max(start, end_line))
    lines = target.read_text(encoding="utf-8", errors="ignore").splitlines()
    selected = lines[start - 1 : end]
    return "\n".join(f"{i}: {text}" for i, text in enumerate(selected, start=start))


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
