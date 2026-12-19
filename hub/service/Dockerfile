# NetPort hub control plane. Needs host networking + NET_ADMIN to manage the host's wg0.
# Debian slim: apt verifies packages by signature, and radclient matches the FreeRADIUS image.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends wireguard-tools freeradius-utils iproute2 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.HUB_LISTEN_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/server.js"]
