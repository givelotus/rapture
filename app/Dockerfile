# Builds the workspace frontend. Use --target pwa for a service-worker release.
FROM node:24-bookworm AS builder

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build
COPY . .
RUN yarn install --frozen-lockfile

# Public browser settings only. Provider credentials belong to the relay.
ARG APP_BRAND=frank
ARG QCLI_GIT_COMMIT_HASH
ARG QCLI_FRANK_BASE_CHAIN
ARG QCLI_MONAD_RELAY_BASE_URL
ARG QCLI_MONAD_RPC_CHAIN
ARG QCLI_MONAD_STAMP_BURN_ADDRESS
ENV APP_BRAND=${APP_BRAND} \
    QCLI_GIT_COMMIT_HASH=${QCLI_GIT_COMMIT_HASH} \
    QCLI_FRANK_BASE_CHAIN=${QCLI_FRANK_BASE_CHAIN} \
    QCLI_MONAD_RELAY_BASE_URL=${QCLI_MONAD_RELAY_BASE_URL} \
    QCLI_MONAD_RPC_CHAIN=${QCLI_MONAD_RPC_CHAIN} \
    QCLI_MONAD_STAMP_BURN_ADDRESS=${QCLI_MONAD_STAMP_BURN_ADDRESS}

FROM builder AS pwa-build
ENV QCLI_BUNDLED_EXTENSION_DOWNLOADS=false
RUN yarn --cwd app build:pwa --skip-extensions && yarn --cwd app check:pwa

FROM nginx:1.27-alpine AS web
COPY app/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80

FROM nginx:1.27-alpine AS pwa
COPY app/nginx-pwa.conf /etc/nginx/nginx.conf
COPY --from=pwa-build /build/app/dist/pwa /usr/share/nginx/html
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx", "-g", "daemon off;"]

# Keep the SPA available for the existing Compose and Docker callers.
FROM builder AS spa-build
RUN yarn --cwd app prepare:packages && yarn --cwd app quasar build -m spa \
    && DOCS_OUT_DIR=/build/app/dist/spa/docs yarn docs:dist

FROM web AS spa
COPY --from=spa-build /build/app/dist/spa /usr/share/nginx/html
