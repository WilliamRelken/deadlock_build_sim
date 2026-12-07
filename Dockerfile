# Production image: PocketBase serving the API (saved/shared builds) and the
# static SolidJS build.   docker build -t dlb_sim .
ARG PB_VERSION=0.40.1
ARG PNPM_VERSION=10.28.2

# ---- dev runtime for the web container ----
# Debian, not Alpine: Vite/Tailwind native binaries are glibc-linked.
FROM node:22-slim AS web-dev
ARG PNPM_VERSION
RUN npm install -g pnpm@${PNPM_VERSION}
WORKDIR /app/web

# ---- build the static site ----
FROM web-dev AS frontend
ENV CI=true
WORKDIR /build
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml web/.npmrc ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

# ---- dev runtime for the pb container (entrypoint.sh fetches PocketBase) ----
FROM alpine AS dev
RUN apk add --no-cache ca-certificates unzip wget
WORKDIR /app/pb

# ---- fetch PocketBase ----
FROM alpine AS pocketbase
ARG PB_VERSION
ARG PB_ARCH=linux_amd64
WORKDIR /download
RUN apk add --no-cache unzip wget \
  && wget -q "https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_${PB_ARCH}.zip" -O pb.zip \
  && unzip pb.zip pocketbase

FROM alpine
WORKDIR /app/pb
RUN apk add --no-cache ca-certificates
COPY --from=pocketbase /download/pocketbase /app/pb/pocketbase
COPY pb/pb_hooks ./pb_hooks
COPY pb/pb_migrations ./pb_migrations
COPY --from=frontend /build/dist ./pb_public
EXPOSE 8090
# Mount /app/pb/pb_data to persist saved builds.
CMD ["/app/pb/pocketbase", "serve", "--automigrate=false", "--http", "0.0.0.0:8090"]
