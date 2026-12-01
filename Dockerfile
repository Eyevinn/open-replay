# One image, one service (ADR-0010, ADR-0011): the API and the Studio, served from the same origin.
# Both are built from this repository; the Studio is the studio/ folder.

# The Studio. A production build calls the API on its own origin, so it needs no address.
FROM node:22-alpine AS studio
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY studio/package.json studio/
RUN pnpm install --frozen-lockfile --filter open-replay-studio
COPY studio studio
RUN pnpm --filter open-replay-studio build

FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY studio/package.json studio/
RUN pnpm install --frozen-lockfile --filter open-replay
COPY tsconfig.json ./
COPY src ./src
RUN pnpm run build

FROM node:22-alpine AS runtime
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY studio/package.json studio/
RUN pnpm install --frozen-lockfile --prod --filter open-replay
COPY --from=build /app/dist ./dist
COPY --from=studio /app/studio/dist ./public
RUN chown -R appuser:appgroup /app
USER appuser
# OSC runs services on 8080.
ENV PORT=8080
EXPOSE 8080
CMD ["node", "dist/main.js"]
