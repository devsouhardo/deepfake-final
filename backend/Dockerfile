FROM python:3.11-slim

WORKDIR /app/backend

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

COPY common /app/common
COPY backend/pyproject.toml backend/README.md ./
COPY backend/src ./src/

RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -e ../common -e .

EXPOSE 8003

CMD ["python", "-m", "uvicorn", "deepfake_backend.main:app", "--host", "0.0.0.0", "--port", "8003"]
