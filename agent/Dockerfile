FROM python:3.11-slim AS builder

WORKDIR /app/agent

ENV PYTHONUNBUFFERED=1

RUN pip install --no-cache-dir uv

COPY common /app/common
COPY agent/pyproject.toml agent/uv.lock agent/README.md ./
COPY agent/src ./src/

RUN uv sync --frozen --no-dev

FROM python:3.11-slim

WORKDIR /app/agent

ENV PYTHONUNBUFFERED=1 \
    PATH="/app/agent/.venv/bin:${PATH}"

RUN useradd --system --create-home --shell /usr/sbin/nologin appuser

COPY --from=builder --chown=appuser:appuser /app/common /app/common
COPY --from=builder --chown=appuser:appuser /app/agent/.venv /app/agent/.venv
COPY --from=builder --chown=appuser:appuser /app/agent/src /app/agent/src

USER appuser

EXPOSE 8002

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8002/health', timeout=3).status == 200 else 1)"

CMD ["deepfake-agent", "serve", "--host", "0.0.0.0", "--port", "8002"]
