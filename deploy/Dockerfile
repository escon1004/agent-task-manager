# Agent Task Manager production image (one image, three processes: backend 4000, agent 4100, mcp 4200; see deploy/docker-compose.yml).
# Built in GitHub Actions (deploy.yml) and shipped to the server with docker save/load, so the server never builds.
FROM node:22-bookworm-slim
LABEL app=agent-task
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY agent-task-frontend/package.json agent-task-frontend/package-lock.json agent-task-frontend/
RUN cd agent-task-frontend && npm ci --no-audit --no-fund
COPY agent-task-backend/package.json agent-task-backend/package-lock.json agent-task-backend/
COPY agent-task-backend/prisma agent-task-backend/prisma
# full install: the backend start script (scripts/demo.mjs) runs `prisma migrate deploy` and the tsx seed on first start
RUN cd agent-task-backend && npm ci --no-audit --no-fund
COPY agent-task-agent/package.json agent-task-agent/package-lock.json agent-task-agent/
RUN cd agent-task-agent && npm ci --omit=dev --no-audit --no-fund
COPY agent-task-mcp/package.json agent-task-mcp/package-lock.json agent-task-mcp/
RUN cd agent-task-mcp && npm ci --omit=dev --no-audit --no-fund

COPY . .
RUN cd agent-task-frontend && npm run build && rm -rf node_modules
RUN cd agent-task-backend && npx prisma generate && npx prisma generate --schema prisma/postgres/schema.prisma && npx nest build

ENV NODE_ENV=production TZ=Asia/Seoul
