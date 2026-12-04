from __future__ import annotations

import ast
import math
import os
import re
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

try:
    from mcp.server import MCPServer
except ImportError:
    from mcp.server.fastmcp import FastMCP as MCPServer

REPO_ROOT = (Path(__file__).resolve().parents[2] / ".repos" / "fastapi").resolve()
MAX_CHUNK_LINES = 40
MAX_READ_FILE_LINES = 80
MAX_TOP_K = 12
MAX_QUERY_CHARS = 2_000
MAX_INDEXED_FILE_BYTES = 2 * 1024 * 1024  # 2 MiB guard against oversized blobs
DEFAULT_SKIP_DIRS = frozenset(
    {".git", ".venv", "__pycache__", "node_modules", "docs", "docs_src"}
)

_TOKEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|[0-9]+")
_CAMEL_1_RE = re.compile(r"([a-z0-9])([A-Z])")
_CAMEL_2_RE = re.compile(r"([A-Z]+)([A-Z][a-z])")

mcp = MCPServer("PatchArena-ReadOnly-Repo")


def _has_symlink_component(candidate: Path, root: Path) -> bool:
    """Return True if `candidate` or any ancestor below `root` is a symbolic link."""
    current = candidate
    while True:
        if current.is_symlink():
            return True
        if current == root or current.parent == current:
            break
        current = current.parent
    return False


def _safe_resolve(relative_path: str, root: Path | None = None) -> Path:
    """Resolve `relative_path` strictly inside `root`, blocking traversal and symlinks."""
    base_root = (root or REPO_ROOT).resolve()
    if "\x00" in relative_path:
        raise ValueError("Path traversal blocked: NUL byte in path")

    cleaned = relative_path.strip()
    raw_path = Path(cleaned) if cleaned else Path(".")
    if raw_path.is_absolute() or cleaned.startswith(("/", "\\")):
        raise ValueError(f"Path traversal blocked: {relative_path}")

    lexical_target = base_root / raw_path
    # Check resolved containment first (catches `..` escapes before walking ancestors).
    resolved_target = lexical_target.resolve()
    if not resolved_target.is_relative_to(base_root):
        raise ValueError(f"Path traversal blocked: {relative_path}")

    # Block symlink escapes inside the repository tree itself.
    normalized_lexical = Path(os.path.normpath(str(lexical_target)))
    if not normalized_lexical.is_relative_to(base_root) or _has_symlink_component(
        normalized_lexical, base_root
    ):
        raise ValueError(f"Symlink or path traversal blocked: {relative_path}")

    return resolved_target


def _iter_safe_py_files(
    scan_dir: Path,
    repo_root: Path,
    *,
    skip_dirs: frozenset[str] = frozenset(),
) -> list[Path]:
    """Walk `scan_dir` without following symlinks and return safe `.py` files under `repo_root`."""
    resolved_root = repo_root.resolve()
    if scan_dir.is_symlink():
        return []
    resolved_scan = scan_dir.resolve()
    if not resolved_scan.is_relative_to(resolved_root) or not resolved_scan.is_dir():
        return []

    collected: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(resolved_scan, followlinks=False):
        current_dir = Path(dirpath)
        # Prune skipped directories and symlinked directories in-place for speed and safety.
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in skip_dirs and not (current_dir / d).is_symlink()
        )
        for fname in sorted(filenames):
            if not fname.endswith(".py"):
                continue
            fpath = current_dir / fname
            if fpath.is_symlink():
                continue
            try:
                resolved_file = fpath.resolve()
                if not resolved_file.is_relative_to(resolved_root):
                    continue
                st = resolved_file.stat()
                if st.st_size > MAX_INDEXED_FILE_BYTES:
                    continue
            except OSError:
                continue
            if resolved_file.is_file():
                collected.append(resolved_file)
    return sorted(collected)


def tokenize_code(text: str) -> list[str]:
    """Tokenize Python code and queries into full identifiers plus snake/CamelCase parts."""
    tokens: list[str] = []
    for raw in _TOKEN_RE.findall(text):
        full = raw.lower().strip("_")
        if len(full) >= 2:
            tokens.append(full)
        # Split snake_case and CamelCase into sub-tokens for strong lexical recall.
        expanded = _CAMEL_2_RE.sub(r"\1_\2", _CAMEL_1_RE.sub(r"\1_\2", raw))
        parts = [p.lower() for p in expanded.split("_") if len(p) >= 2]
        if len(parts) > 1:
            tokens.extend(parts)
    return tokens


def format_trimmed_snippet(
    lines: list[str],
    start_line: int,
    end_line: int,
    max_lines: int = MAX_CHUNK_LINES,
) -> tuple[str, bool]:
    """Return a line-numbered code snippet capped to at most `max_lines` lines."""
    if max_lines < 1:
        return "", True
    selected = lines[start_line - 1 : end_line]
    if len(selected) <= max_lines:
        rendered = "\n".join(
            f"{lineno}: {text}" for lineno, text in enumerate(selected, start=start_line)
        )
        return rendered, False

    if max_lines == 1:
        return f"{start_line}: {selected[0]}", True

    kept = selected[: max_lines - 1]
    omitted = len(selected) - len(kept)
    next_line = start_line + len(kept)
    rendered_lines = [
        f"{lineno}: {text}" for lineno, text in enumerate(kept, start=start_line)
    ]
    rendered_lines.append(
        f"# ... ({omitted} more lines omitted; lines {next_line}-{end_line})"
    )
    return "\n".join(rendered_lines), True


@dataclass(frozen=True, slots=True)
class SymbolChunk:
    path: str
    symbol: str
    kind: str
    start_line: int
    end_line: int
    snippet: str
    truncated: bool


class BM25ASTIndex:
    """Fast pure-Python Okapi BM25 index over AST-extracted Python classes and functions."""

    def __init__(
        self,
        chunks: list[SymbolChunk],
        doc_tokens: list[list[str]],
        *,
        k1: float = 1.5,
        b: float = 0.75,
    ) -> None:
        self.chunks = chunks
        self.k1 = k1
        self.b = b
        self.doc_lens: list[int] = [len(toks) for toks in doc_tokens]
        total_len = sum(self.doc_lens)
        self.avgdl: float = (total_len / len(chunks)) if chunks else 1.0

        postings: dict[str, list[tuple[int, int]]] = defaultdict(list)
        for doc_idx, toks in enumerate(doc_tokens):
            counts = Counter(toks)
            for term, tf in counts.items():
                postings[term].append((doc_idx, tf))

        self.postings: dict[str, list[tuple[int, int]]] = dict(postings)
        n_docs = len(chunks)
        # Non-negative Lucene/BM25+ IDF variant so small repos still rank cleanly.
        self.idf: dict[str, float] = {
            term: math.log(1.0 + (n_docs - len(doc_list) + 0.5) / (len(doc_list) + 0.5))
            for term, doc_list in self.postings.items()
        }

    @classmethod
    def build(
        cls,
        repo_root: Path,
        subdirs: tuple[str, ...] | None = None,
        max_chunk_lines: int = MAX_CHUNK_LINES,
    ) -> BM25ASTIndex:
        """Scan Python files under `repo_root` and build the AST + BM25 symbol index."""
        root = repo_root.resolve()
        if not root.exists() or not root.is_dir():
            return cls([], [])

        scan_roots: list[Path] = []
        if subdirs is not None:
            for sub in subdirs:
                try:
                    candidate = _safe_resolve(sub, root=root)
                except ValueError:
                    continue
                if candidate.is_dir():
                    scan_roots.append(candidate)
        elif (root / "fastapi").is_dir() and not (root / "fastapi").is_symlink():
            scan_roots.append((root / "fastapi").resolve())
        else:
            scan_roots.append(root)

        py_files: list[Path] = []
        seen: set[Path] = set()
        for base in scan_roots:
            for path in _iter_safe_py_files(base, root, skip_dirs=DEFAULT_SKIP_DIRS):
                if path not in seen:
                    seen.add(path)
                    py_files.append(path)

        chunks: list[SymbolChunk] = []
        doc_tokens: list[list[str]] = []

        for path in py_files:
            rel_path = path.relative_to(root).as_posix()
            try:
                source = path.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            file_chunks, file_tokens = _extract_file_chunks(
                rel_path=rel_path,
                source=source,
                max_chunk_lines=max_chunk_lines,
            )
            chunks.extend(file_chunks)
            doc_tokens.extend(file_tokens)

        return cls(chunks, doc_tokens)

    def search(self, query: str, top_k: int = 6) -> list[dict]:
        """Rank indexed AST symbol chunks against `query` using Okapi BM25."""
        if not query or not query.strip() or not self.chunks or top_k <= 0:
            return []

        bounded_query = query[:MAX_QUERY_CHARS]
        clamped_k = min(top_k, MAX_TOP_K)
        q_counts = Counter(tokenize_code(bounded_query))
        if not q_counts:
            return []

        scores: dict[int, float] = defaultdict(float)
        avgdl = self.avgdl or 1.0

        for term, q_tf in q_counts.items():
            idf_val = self.idf.get(term)
            if idf_val is None:
                continue
            q_weight = 1.0 + math.log(q_tf)
            for doc_idx, tf in self.postings[term]:
                dl = self.doc_lens[doc_idx]
                denom = tf + self.k1 * (1.0 - self.b + self.b * (dl / avgdl))
                scores[doc_idx] += q_weight * idf_val * (tf * (self.k1 + 1.0)) / denom

        if not scores:
            return []

        ranked = sorted(
            scores.items(),
            key=lambda item: (
                -item[1],
                self.chunks[item[0]].path,
                self.chunks[item[0]].start_line,
            ),
        )[:clamped_k]

        results: list[dict] = []
        for doc_idx, score in ranked:
            chunk = self.chunks[doc_idx]
            results.append(
                {
                    "path": chunk.path,
                    "symbol": chunk.symbol,
                    "kind": chunk.kind,
                    "start_line": chunk.start_line,
                    "end_line": chunk.end_line,
                    "score": round(score, 4),
                    "truncated": chunk.truncated,
                    "snippet": chunk.snippet,
                }
            )
        return results


def _node_start_line(node: ast.AST) -> int:
    decorators = getattr(node, "decorator_list", None) or []
    lines = [getattr(node, "lineno", 1)]
    lines.extend(getattr(d, "lineno", lines[0]) for d in decorators)
    return max(1, min(lines))


def _extract_file_chunks(
    rel_path: str,
    source: str,
    max_chunk_lines: int = MAX_CHUNK_LINES,
) -> tuple[list[SymbolChunk], list[list[str]]]:
    """Parse a Python source file with `ast` and extract searchable symbol chunks."""
    lines = source.splitlines()
    if not lines:
        return [], []

    path_tokens = tokenize_code(rel_path)

    try:
        tree = ast.parse(source, filename=rel_path)
    except SyntaxError:
        snippet, truncated = format_trimmed_snippet(lines, 1, len(lines), max_chunk_lines)
        chunk = SymbolChunk(
            path=rel_path,
            symbol="<module>",
            kind="module",
            start_line=1,
            end_line=len(lines),
            snippet=snippet,
            truncated=truncated,
        )
        return [chunk], [path_tokens * 2 + tokenize_code(source)]

    chunks: list[SymbolChunk] = []
    doc_tokens: list[list[str]] = []

    def visit_body(body: list[ast.stmt], class_stack: list[str]) -> None:
        for node in body:
            if isinstance(node, ast.ClassDef):
                qualname = ".".join([*class_stack, node.name])
                start_line = _node_start_line(node)
                end_line = getattr(node, "end_lineno", None) or start_line
                snippet, truncated = format_trimmed_snippet(
                    lines, start_line, end_line, max_chunk_lines
                )
                docstring = ast.get_docstring(node) or ""
                header_slice = "\n".join(
                    lines[start_line - 1 : min(end_line, start_line + max_chunk_lines - 1)]
                )
                symbol_toks = tokenize_code(qualname)
                toks = (
                    path_tokens * 2
                    + symbol_toks * 3
                    + tokenize_code(docstring) * 2
                    + tokenize_code(header_slice)
                )
                chunks.append(
                    SymbolChunk(
                        path=rel_path,
                        symbol=qualname,
                        kind="class",
                        start_line=start_line,
                        end_line=end_line,
                        snippet=snippet,
                        truncated=truncated,
                    )
                )
                doc_tokens.append(toks)
                visit_body(node.body, [*class_stack, node.name])

            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                qualname = ".".join([*class_stack, node.name])
                start_line = _node_start_line(node)
                end_line = getattr(node, "end_lineno", None) or start_line
                is_async = isinstance(node, ast.AsyncFunctionDef)
                if class_stack:
                    kind = "async_method" if is_async else "method"
                else:
                    kind = "async_function" if is_async else "function"

                snippet, truncated = format_trimmed_snippet(
                    lines, start_line, end_line, max_chunk_lines
                )
                body_text = "\n".join(lines[start_line - 1 : end_line])
                docstring = ast.get_docstring(node) or ""
                symbol_toks = tokenize_code(qualname)
                toks = (
                    path_tokens * 2
                    + symbol_toks * 3
                    + tokenize_code(docstring) * 2
                    + tokenize_code(body_text)
                )
                chunks.append(
                    SymbolChunk(
                        path=rel_path,
                        symbol=qualname,
                        kind=kind,
                        start_line=start_line,
                        end_line=end_line,
                        snippet=snippet,
                        truncated=truncated,
                    )
                )
                doc_tokens.append(toks)

    visit_body(tree.body, [])

    if not chunks:
        snippet, truncated = format_trimmed_snippet(lines, 1, len(lines), max_chunk_lines)
        chunks.append(
            SymbolChunk(
                path=rel_path,
                symbol="<module>",
                kind="module",
                start_line=1,
                end_line=len(lines),
                snippet=snippet,
                truncated=truncated,
            )
        )
        doc_tokens.append(path_tokens * 2 + tokenize_code(source))

    return chunks, doc_tokens


_SYMBOL_INDEX: BM25ASTIndex = BM25ASTIndex.build(REPO_ROOT)


def get_symbol_index() -> BM25ASTIndex:
    """Return the prebuilt startup BM25 + AST symbol index."""
    return _SYMBOL_INDEX


@mcp.tool()
def retrieve_relevant_chunks(query: str, top_k: int = 6) -> list[dict]:
    """Retrieve top-ranked Python classes/functions via local BM25 + AST index (max 40 lines/chunk)."""
    return _SYMBOL_INDEX.search(query=query, top_k=top_k)


@mcp.tool()
def list_repo_files(subdir: str = "fastapi", max_files: int = 80) -> list[str]:
    """List Python files inside an allowlisted subdirectory of the target repository."""
    base = _safe_resolve(subdir)
    if not base.exists() or not base.is_dir() or max_files <= 0:
        return []
    files = [
        p.relative_to(REPO_ROOT).as_posix()
        for p in _iter_safe_py_files(base, REPO_ROOT, skip_dirs=frozenset({".git", "__pycache__"}))
    ]
    return files[: min(max_files, 200)]


@mcp.tool()
def search_code(query: str, subdir: str = "fastapi", max_hits: int = 20) -> list[dict]:
    """Case-insensitive substring search across Python files in the target repository."""
    base = _safe_resolve(subdir)
    bounded = query.strip()[:MAX_QUERY_CHARS]
    if not bounded or not base.exists() or max_hits <= 0:
        return []
    needle = bounded.lower()
    cap = min(max_hits, 50)
    hits: list[dict] = []
    for path in _iter_safe_py_files(base, REPO_ROOT, skip_dirs=frozenset({".git", "__pycache__"})):
        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        rel = path.relative_to(REPO_ROOT).as_posix()
        for idx, line in enumerate(lines, start=1):
            if needle in line.lower():
                hits.append(
                    {
                        "path": rel,
                        "line": idx,
                        "snippet": line.strip()[:180],
                    }
                )
                if len(hits) >= cap:
                    return hits
    return hits


@mcp.tool()
def read_file_range(path: str, start_line: int = 1, end_line: int = 80) -> str:
    """Read a bounded range of lines (max 80 lines) from a file inside the repo."""
    target = _safe_resolve(path)
    if not target.exists() or not target.is_file():
        return f"Error: file not found: {path}"
    try:
        if target.stat().st_size > MAX_INDEXED_FILE_BYTES:
            return f"Error: file exceeds maximum readable size: {path}"
    except OSError:
        return f"Error: unable to stat file: {path}"
    start = max(1, start_line)
    end = min(start + MAX_READ_FILE_LINES - 1, max(start, end_line))
    lines = target.read_text(encoding="utf-8", errors="ignore").splitlines()
    selected = lines[start - 1 : end]
    return "\n".join(f"{i}: {text}" for i, text in enumerate(selected, start=start))


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
