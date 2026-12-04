from __future__ import annotations

import ast
import math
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
DEFAULT_SKIP_DIRS = frozenset(
    {".git", ".venv", "__pycache__", "node_modules", "docs", "docs_src"}
)

_TOKEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|[0-9]+")
_CAMEL_1_RE = re.compile(r"([a-z0-9])([A-Z])")
_CAMEL_2_RE = re.compile(r"([A-Z]+)([A-Z][a-z])")

mcp = MCPServer("PatchArena-ReadOnly-Repo")


def _safe_resolve(relative_path: str) -> Path:
    target = (REPO_ROOT / relative_path).resolve()
    if not target.is_relative_to(REPO_ROOT):
        raise ValueError(f"Path traversal blocked: {relative_path}")
    return target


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
                candidate = (root / sub).resolve()
                if candidate.is_relative_to(root) and candidate.is_dir():
                    scan_roots.append(candidate)
        elif (root / "fastapi").is_dir():
            scan_roots.append((root / "fastapi").resolve())
        else:
            scan_roots.append(root)

        py_files: list[Path] = []
        for base in scan_roots:
            for path in sorted(base.rglob("*.py")):
                if not path.is_file():
                    continue
                rel_parts = path.relative_to(root).parts
                if any(part in DEFAULT_SKIP_DIRS for part in rel_parts[:-1]):
                    continue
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

        clamped_k = min(top_k, MAX_TOP_K)
        q_counts = Counter(tokenize_code(query))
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
                # Index class header + annotations/docstring without diluting by full method bodies.
                header_slice = "\n".join(lines[start_line - 1 : min(end_line, start_line + max_chunk_lines - 1)])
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
def read_file_range(path: str, start_line: int = 1, end_line: int = 80) -> str:
    """Read a bounded range of lines (max 80 lines) from a file inside the repo."""
    target = _safe_resolve(path)
    if not target.exists() or not target.is_file():
        return f"Error: file not found: {path}"
    start = max(1, start_line)
    end = min(start + MAX_READ_FILE_LINES - 1, max(start, end_line))
    lines = target.read_text(encoding="utf-8", errors="ignore").splitlines()
    selected = lines[start - 1 : end]
    return "\n".join(f"{i}: {text}" for i, text in enumerate(selected, start=start))


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
