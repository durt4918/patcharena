FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy

WORKDIR /app

# Install uv for deterministic environment sync from uv.lock
RUN pip install --no-cache-dir uv

COPY pyproject.toml uv.lock ./
COPY src ./src
RUN uv sync --frozen --no-dev

COPY agents ./agents
COPY packages ./packages
COPY apps/api ./apps/api
COPY evals/benchmark_results.json ./evals/benchmark_results.json
COPY evals/dataset/issues.json ./evals/dataset/issues.json

EXPOSE 8000 8001

# Default entrypoint runs the FastAPI SSE backend; override CMD for MCP server.
CMD ["uv", "run", "uvicorn", "apps.api.main:app", "--host", "0.0.0.0", "--port", "8001"]
