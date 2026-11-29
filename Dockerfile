FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY public ./public
COPY plugin ./plugin
COPY install.sh install.ps1 ./
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production PORT=8080 BIND_HOST=0.0.0.0 DB_PATH=/data/gateway.sqlite
USER node
EXPOSE 8080
CMD ["node", "src/server.mjs"]
