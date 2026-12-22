# RepoReel: website, queue, worker and video engine in one container.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg espeak-ng \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts/sandbox-check.ts ./scripts/sandbox-check.ts
COPY web ./web
COPY assets ./assets
COPY tsconfig.json ./
# Runs as the unprivileged user pwuser, never root: Chromium refuses to sandbox itself as root, and RepoReel refuses to start with the
# sandbox disabled when NODE_ENV=production. Start the container with docker/seccomp-chromium.json (see docker/README.md and docs/DEPLOY.md).
# Videos, the database and backups live in /data. Mount a volume there.
RUN mkdir -p /data && chown -R pwuser:pwuser /data /app
USER pwuser
ENV HOST=0.0.0.0 PORT=8080 DATA_DIR=/data NODE_ENV=production
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "src/server/main.ts"]
