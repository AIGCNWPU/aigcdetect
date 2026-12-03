FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV SERVICE_HOST=127.0.0.1
ENV SERVICE_PORT=8088
ENV SERVICE_PROXY_HOST=0.0.0.0
ENV SERVICE_PROXY_PORT=8080
EXPOSE 8080
ENTRYPOINT ["node", "src/start.mjs"]
