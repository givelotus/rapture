# Build from the repository root to include the Yarn workspaces.
FROM node:26-bookworm@sha256:893ea48106e988a5f91e69629d6472600daa9d0494adf7db87eb0b886ce82255

WORKDIR /build

COPY . .
RUN npm install --global --ignore-scripts --no-audit --no-fund yarn@1.22.22 \
    && yarn install --frozen-lockfile \
    && yarn --cwd packages/crypto-box tsc -p tsconfig.json \
    && install -d -o 1000 -g 1000 -m 0700 /data

ENV BOT_STATE_DIR=/data \
    TSX_TSCONFIG_PATH=/build/packages/bot/tsconfig.json
USER 1000:1000

ENTRYPOINT ["node", "--import", "tsx", "packages/bot/targets/hosted-all-bots.ts"]
