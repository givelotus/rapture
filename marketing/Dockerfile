ARG NGINX_IMAGE=nginx:1.27-alpine
FROM ${NGINX_IMAGE}
COPY app/nginx-pwa.conf /etc/nginx/nginx.conf
COPY marketing/index.html marketing/site.css /usr/share/nginx/html/
COPY marketing/well-known/cashweb.json /usr/share/nginx/html/.well-known/cashweb.json
COPY app/src/assets/brand-rapture/icon-512.png /usr/share/nginx/html/mark.png
COPY app/src/assets/brand-rapture/favicon.ico /usr/share/nginx/html/favicon.ico
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx", "-g", "daemon off;"]
