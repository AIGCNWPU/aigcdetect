FROM node:22-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md
COPY third_party ./third_party
ENV SERVICE_HOST=127.0.0.1
ENV SERVICE_PORT=8088
ENV SERVICE_PROXY_HOST=0.0.0.0
ENV SERVICE_PROXY_PORT=8080
EXPOSE 8080

FROM base AS local
ENTRYPOINT ["node", "src/stdio.mjs"]

FROM base AS provider
ENTRYPOINT ["node", "src/start.mjs"]
