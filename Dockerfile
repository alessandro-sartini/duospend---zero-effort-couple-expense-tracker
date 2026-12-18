# Politica permanente LTS: usare ESCLUSIVAMENTE tag major LTS di Node.js (es. node:24-alpine,
# mai node:latest, Current, alpha/beta/rc o singole patch fisse).
# Ricostruire sempre con `docker compose build --pull && docker compose up -d` per ricevere
# automaticamente le patch di sicurezza della linea LTS (minimo >= 24.24.0).

# Stage 1: Build frontend React/Vite
FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

ARG VITE_GOOGLE_CLIENT_ID=""
ARG APP_BUILD_SHA="unknown"
ARG APP_BUILD_TIME=""
ENV VITE_GOOGLE_CLIENT_ID=${VITE_GOOGLE_CLIENT_ID} \
    APP_BUILD_SHA=${APP_BUILD_SHA} \
    APP_BUILD_TIME=${APP_BUILD_TIME}

RUN npm run build

# Stage 2: Runtime di produzione Node.js 24 LTS + SQLite nativo
FROM node:24-alpine AS runner

WORKDIR /app

ARG APP_BUILD_SHA="unknown"
ARG APP_BUILD_TIME=""

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DB_PATH=/app/data/duospend.sqlite \
    APP_BUILD_SHA=${APP_BUILD_SHA} \
    APP_BUILD_TIME=${APP_BUILD_TIME}

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/src ./src

RUN mkdir -p /app/data && chown -R 1000:1000 /app

USER 1000:1000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
