# NetPort frontend (static SPA served by nginx). Production uses Vercel; this image is for
# self-hosting / docker compose. VITE_* values are baked in at build time.
FROM node:22-alpine AS build
WORKDIR /app
ARG VITE_API_URL=http://localhost:3000
ARG VITE_TENANT_BASE_DOMAIN=
ARG VITE_DEV_TENANT_SLUG=
ENV VITE_API_URL=$VITE_API_URL VITE_TENANT_BASE_DOMAIN=$VITE_TENANT_BASE_DOMAIN VITE_DEV_TENANT_SLUG=$VITE_DEV_TENANT_SLUG
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
RUN printf '%s\n' \
  'server {' \
  '  listen 80;' \
  '  root /usr/share/nginx/html;' \
  '  add_header X-Frame-Options "DENY" always;' \
  '  add_header X-Content-Type-Options "nosniff" always;' \
  '  add_header Referrer-Policy "strict-origin-when-cross-origin" always;' \
  '  add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=()" always;' \
  '  location /assets/ { add_header Cache-Control "public, max-age=31536000, immutable"; try_files $uri =404; }' \
  '  location / { try_files $uri $uri/ /index.html; }' \
  '}' > /etc/nginx/conf.d/default.conf
EXPOSE 80
