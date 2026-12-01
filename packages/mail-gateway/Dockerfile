# Builds and runs the Frank Email Gateway daemon
# Context must be the repository root because packages/mail-gateway depends on sibling monorepo packages.
FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build

COPY . .
RUN yarn install --frozen-lockfile \
    && yarn --cwd packages/crypto-box tsc -p tsconfig.json

WORKDIR /build/packages/mail-gateway

# Preserve ownership for existing gateway volumes. Rapture builds use UID 1000.
ARG GATEWAY_UID=0
RUN install -d -o "$GATEWAY_UID" -g "$GATEWAY_UID" -m 0700 /data
USER ${GATEWAY_UID}:${GATEWAY_UID}
VOLUME ["/data"]

EXPOSE 2525 8082

CMD ["yarn", "start"]
