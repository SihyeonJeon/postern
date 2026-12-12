FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
RUN mkdir /app/data && chown node:node /app/data
USER node
ENV HOST=0.0.0.0 STORE_PATH=/app/data/duel.sqlite
EXPOSE 3000
CMD ["node", "src/main.ts"]
