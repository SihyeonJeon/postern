FROM node:24-bookworm-slim AS base
WORKDIR /app
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node CHANGELOG.md ./
RUN mkdir /app/data && chown node:node /app/data
ENV HOST=0.0.0.0 STORE_PATH=/app/data/duel.sqlite
EXPOSE 3000
CMD ["node", "src/main.ts"]

FROM base AS fly
RUN apt-get update && apt-get install -y --no-install-recommends util-linux && rm -rf /var/lib/apt/lists/*
COPY --chmod=0755 hosting/fly-start.sh /usr/local/bin/fly-start
ENTRYPOINT ["/usr/local/bin/fly-start"]

FROM base AS local
USER node
