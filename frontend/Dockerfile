FROM nginx:1.27-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY frontend/security-headers.conf /etc/nginx/security-headers.conf
COPY frontend/index.html frontend/boot.js frontend/style.css frontend/app.js frontend/pages.js /usr/share/nginx/html/
COPY frontend/vendor /usr/share/nginx/html/vendor
COPY frontend/fonts /usr/share/nginx/html/fonts
# pre-compress text assets once at build time (served by gzip_static); fonts are already compressed
RUN cd /usr/share/nginx/html && for f in index.html boot.js style.css app.js pages.js vendor/*.js; do gzip -9 -c "$f" > "$f.gz"; done
