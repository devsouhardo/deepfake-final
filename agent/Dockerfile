FROM python:3.11-slim

WORKDIR /app/agent

ENV PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    && rm -rf /var/lib/apt/lists/*

COPY common /app/common
COPY agent/pyproject.toml agent/README.md ./
COPY agent/src ./src/

RUN pip install --no-cache-dir -e ../common -e .

CMD ["deepfake-agent", "serve", "--host", "0.0.0.0", "--port", "8002"]
