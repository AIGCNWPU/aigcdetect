FROM node:22-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY THIRD_PARTY_NOTICES.md ./THIRD_PARTY_NOTICES.md
COPY third_party ./third_party

FROM base AS local
ENTRYPOINT ["node", "src/stdio.mjs"]

FROM base AS provider
ENV MCP_PROFILE=provider
ENV MCP_HOST=0.0.0.0
EXPOSE 8080
ENTRYPOINT ["node", "src/http.mjs"]
