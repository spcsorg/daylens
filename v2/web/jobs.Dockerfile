FROM node:24-bookworm-slim
WORKDIR /srv/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/tsconfig.json ./
COPY web/lib ./lib
COPY app/shared/crashReports.ts app/shared/managedApps.ts /srv/app/shared/
COPY web/scripts ./scripts
COPY web/drizzle ./drizzle
USER node
CMD ["node_modules/.bin/tsx", "scripts/prune.ts", "--apply"]
