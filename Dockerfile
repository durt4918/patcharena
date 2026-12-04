# Stage 1: Build React + TypeScript Live Trace Dashboard
FROM node:22-alpine AS web-builder

WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web/ ./
RUN npm run build

# Stage 2: Production FastAPI + Bundled SPA (Render & Google Cloud Run ready)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    PORT=8080

WORKDIR /app

# Install uv for deterministic environment sync from uv.lock and create non-root user
RUN pip install --no-cache-dir uv && \
    useradd --uid 10001 --create-home --shell /usr/sbin/nologin appuser

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

COPY agents ./agents
COPY packages ./packages
COPY apps/api ./apps/api
COPY evals/benchmark_results.json ./evals/benchmark_results.json
COPY evals/dataset/issues.json ./evals/dataset/issues.json
COPY --from=web-builder /web/dist ./apps/web/dist

RUN chown -R appuser:appuser /app
USER appuser

# Port map: 8000 = MCP Repo Server, 8080 = FastAPI SSE Backend + Bundled SPA (8001 reserved for ADK Web)
EXPOSE 8000 8080

CMD ["sh", "-c", "exec uv run uvicorn apps.api.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
