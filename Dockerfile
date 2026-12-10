# =============================================================================
# Stage 1: Build React 19 + Vite Frontend
# =============================================================================
FROM node:22-alpine AS frontend-builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --legacy-peer-deps

COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
RUN npm run build

# =============================================================================
# Stage 2: Production Python 3.12 FastAPI + Gunicorn/Uvicorn Runtime
# =============================================================================
FROM python:3.12-slim AS runtime
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    NODE_ENV=production \
    ENVIRONMENT=production \
    BACKEND_PORT=8000

RUN useradd --create-home --shell /bin/bash kestrel

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY alembic.ini ./alembic.ini
COPY backend ./backend
COPY public ./public
COPY --from=frontend-builder /app/dist ./dist

RUN mkdir -p /app/data/uploads && chown -R kestrel:kestrel /app
USER kestrel

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health/ready', timeout=3)"

CMD ["sh", "-c", "alembic upgrade head && gunicorn backend.main:app -k uvicorn.workers.UvicornWorker --workers ${WEB_CONCURRENCY:-4} --bind 0.0.0.0:${BACKEND_PORT:-8000} --timeout 60 --access-logfile -"]
