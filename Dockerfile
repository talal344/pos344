FROM node:22-bookworm-slim AS workspace
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @pos-pro/api... build
RUN pnpm --filter @pos-pro/api deploy --legacy --prod /out

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=workspace --chown=node:node /out ./
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
