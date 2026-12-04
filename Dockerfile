FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy

WORKDIR /app

# Install uv for deterministic environment sync from uv.lock
RUN pip install --no-cache-dir uv && \
    useradd --uid 10001 --create-home --shell /usr/sbin/nologin appuser

COPY pyproject.toml uv.lock ./
COPY src ./src
RUN uv sync --frozen --no-dev

COPY agents ./agents
COPY packages ./packages
COPY apps/api ./apps/api
COPY evals/benchmark_results.json ./evals/benchmark_results.json
COPY evals/dataset/issues.json ./evals/dataset/issues.json

RUN chown -R appuser:appuser /app
USER appuser

# Port map: 8000 = MCP Repo Server, 8080 = FastAPI SSE Backend (8001 reserved for ADK Web)
EXPOSE 8000 8080

CMD ["uv", "run", "uvicorn", "apps.api.main:app", "--host", "0.0.0.0", "--port", "8080"]
