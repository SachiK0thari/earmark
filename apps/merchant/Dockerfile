# The demo merchant. Run exactly one instance per facilitator key, with a volume at /data for its quotes.
# Build from the repo root: docker build -f apps/merchant/Dockerfile .
FROM node:22-bookworm-slim
RUN npm install -g pnpm@10.8.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@earmark/merchant..." && mkdir /data && chown node:node /data
ENV MERCHANT_DB=/data/quotes.db
USER node
WORKDIR /repo/apps/merchant
EXPOSE 4021
CMD ["node", "--disable-warning=ExperimentalWarning", "--import", "tsx", "src/main.ts"]
