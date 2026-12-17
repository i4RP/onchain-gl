# Build context = repository root:  docker build -f engine/Dockerfile -t ibex-engine .
FROM node:22-alpine
ENV NODE_ENV=production
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY shared/package.json shared/package.json
COPY engine/package.json engine/package.json
RUN pnpm install --frozen-lockfile --prod --filter @ibex/engine... --ignore-scripts
COPY shared shared
COPY engine engine
COPY deployments deployments
USER node
ENV PORT=8787 LOG_DIR=/tmp/ibex-logs
EXPOSE 8787
WORKDIR /app/engine
CMD ["node", "--import", "tsx", "src/index.ts"]
