FROM python:3.11-slim AS builder

WORKDIR /app/backend

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN pip install --no-cache-dir uv

COPY common /app/common
COPY backend/pyproject.toml backend/uv.lock backend/README.md ./
COPY backend/src ./src/

RUN uv sync --frozen --no-dev

FROM python:3.11-slim

WORKDIR /app/backend

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/app/backend/.venv/bin:${PATH}"

RUN useradd --system --create-home --shell /usr/sbin/nologin appuser

COPY --from=builder --chown=appuser:appuser /app/common /app/common
COPY --from=builder --chown=appuser:appuser /app/backend/.venv /app/backend/.venv
COPY --from=builder --chown=appuser:appuser /app/backend/src /app/backend/src

USER appuser

EXPOSE 8003

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8003/health', timeout=3).status == 200 else 1)"

CMD ["python", "-m", "uvicorn", "deepfake_backend.main:app", "--host", "0.0.0.0", "--port", "8003"]
