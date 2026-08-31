FROM python:3.11-slim

WORKDIR /app/agent

ENV PYTHONUNBUFFERED=1

RUN pip install --no-cache-dir uv

COPY common /app/common
COPY agent/pyproject.toml agent/uv.lock agent/README.md ./
COPY agent/src ./src/

RUN uv sync --frozen --no-dev

ENV PATH="/app/agent/.venv/bin:${PATH}"

CMD ["deepfake-agent", "serve", "--host", "0.0.0.0", "--port", "8002"]
