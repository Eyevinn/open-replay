# One image, one service (ADR-0010): the API and the Studio, served from the same origin.

# The Studio, built from its own repo. A production build calls the API on its own origin, so it needs no address.
FROM node:22-alpine AS studio
ARG STUDIO_REPO=https://github.com/Eyevinn/open-replay-studio.git
ARG STUDIO_REF=main
RUN apk add --no-cache git && corepack enable
WORKDIR /studio
RUN git clone --depth 1 --branch "$STUDIO_REF" "$STUDIO_REPO" . && pnpm install --frozen-lockfile && pnpm build

FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN pnpm run build

FROM node:22-alpine AS runtime
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.33.3 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY --from=build /app/dist ./dist
COPY --from=studio /studio/dist ./public
RUN chown -R appuser:appgroup /app
USER appuser
# OSC runs services on 8080.
ENV PORT=8080
EXPOSE 8080
CMD ["node", "dist/main.js"]
