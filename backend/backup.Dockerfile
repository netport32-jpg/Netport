# Nightly encrypted database copy, and the tools to restore one. Build from backend/:
#   docker build -f backup.Dockerfile -t netport-backup:dev .
# The PostgreSQL version must be the same major version as the live database.
FROM postgres:16-alpine
RUN apk add --no-cache nodejs npm gnupg aws-cli
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && apk del npm
COPY scripts/db-tools.mjs scripts/backup-db.mjs scripts/restore-db.mjs ./scripts/
RUN adduser -D -u 1000 backup
USER backup
ENTRYPOINT []
CMD ["node", "scripts/backup-db.mjs"]
