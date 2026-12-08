# The demo agent's scripted scenarios. A one-shot command, not a service: docker compose run --rm agent scenario happy
# Build from the repo root: docker build -f apps/agent/Dockerfile .
FROM node:22-bookworm-slim
RUN npm install -g pnpm@10.8.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@earmark/agent..."
USER node
WORKDIR /repo/apps/agent
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/cli.ts"]
CMD ["list"]
