FROM python:3.11-slim

WORKDIR /app/backend

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN pip install --no-cache-dir uv

COPY common /app/common
COPY backend/pyproject.toml backend/uv.lock backend/README.md ./
COPY backend/src ./src/

RUN uv sync --frozen --no-dev

EXPOSE 8003

ENV PATH="/app/backend/.venv/bin:${PATH}"

CMD ["python", "-m", "uvicorn", "deepfake_backend.main:app", "--host", "0.0.0.0", "--port", "8003"]
