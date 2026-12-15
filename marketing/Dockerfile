ARG NGINX_IMAGE=nginx:1.27-alpine

FROM node:24-bookworm AS docs
WORKDIR /build
COPY package.json yarn.lock ./
COPY packages/docs/package.json packages/docs/package.json
RUN yarn install --frozen-lockfile --production
COPY packages/docs/ packages/docs/
COPY docs/CASHWEB-PROTOCOL-SPEC.md docs/CASHWEB-PROTOCOL-SPEC.md
COPY docs/protocol/open-handle-discovery.md docs/protocol/open-handle-discovery.md
COPY app/config/brand.cjs app/config/brands.json app/config/
COPY app/src/assets/brand-rapture/icon-32.png app/src/assets/brand-rapture/icon-32.png
RUN APP_BRAND=rapture DOCS_MARKETING_ORIGIN=https://rapture.im DOCS_OUT_DIR=/build/docs-dist yarn docs:dist \
    && mv /build/docs-dist/sitemap.xml /build/sitemap.xml

FROM node:24-bookworm AS social-card
RUN apt-get update \
    && apt-get install -y --no-install-recommends imagemagick fonts-liberation2 \
    && rm -rf /var/lib/apt/lists/*
COPY app/src/assets/brand-rapture/wordmark.png /wordmark.png
COPY marketing/render-social-card.sh /render-social-card.sh
RUN sh /render-social-card.sh /wordmark.png /rapture-social-card.png

FROM ${NGINX_IMAGE}
COPY marketing/nginx.conf /etc/nginx/nginx.conf
COPY marketing/index.html marketing/privacy.html marketing/support.html marketing/site.css marketing/robots.txt /usr/share/nginx/html/
COPY marketing/well-known/cashweb.json /usr/share/nginx/html/.well-known/cashweb.json
COPY marketing/well-known/handle.json /usr/share/nginx/html/.well-known/handle.json
COPY app/src/assets/brand-rapture/icon-512.png /usr/share/nginx/html/mark.png
COPY app/src/assets/brand-rapture/favicon.ico /usr/share/nginx/html/favicon.ico
COPY --from=docs /build/docs-dist/ /usr/share/nginx/html/docs/
COPY --from=docs /build/sitemap.xml /usr/share/nginx/html/sitemap.xml
COPY --from=social-card /rapture-social-card.png /usr/share/nginx/html/rapture-social-card.png
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx", "-g", "daemon off;"]
