# The web app: pages, live demo and deposit relayer. Run exactly one instance (limits live in its memory).
# Build from the repo root: docker build -f apps/web/Dockerfile --build-arg MERCHANT_PUBLIC_URL=https://… .
FROM node:22-bookworm-slim AS build
RUN npm install -g pnpm@10.8.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@earmark/web..."
# Baked into the security policy: the browser may call this merchant.
ARG MERCHANT_PUBLIC_URL
RUN test -n "$MERCHANT_PUBLIC_URL" && pnpm --filter @earmark/web build

FROM node:22-bookworm-slim
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 WEB_DB=/data/web.db
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/web/server.js"]
