FROM node:24-bookworm-slim AS build
WORKDIR /build/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY web/next.config.ts web/tsconfig.json web/proxy.ts web/instrumentation*.ts ./
COPY web/app ./app
COPY web/lib ./lib
COPY app/shared/weekTasks.ts app/shared/firm.ts app/shared/managedApps.ts app/shared/bucket.ts app/shared/crashReports.ts app/shared/enterpriseRelease.ts app/shared/productEvents.ts app/shared/workRelease.ts /build/app/shared/
COPY app/renderer/src/styles /build/app/renderer/src/styles
COPY app/renderer/src/fonts /build/app/renderer/src/fonts
COPY app/renderer/src/screens/ask /build/app/renderer/src/screens/ask
COPY app/renderer/src/ui/anchor.ts /build/app/renderer/src/ui/
COPY app/renderer/src/screens/onboarding/Sky.tsx app/renderer/src/screens/onboarding/sunPath.ts app/renderer/src/screens/onboarding/Preview.tsx app/renderer/src/screens/onboarding/preview.css app/renderer/src/screens/onboarding/welcome.css app/renderer/src/screens/onboarding/sign-in.css app/renderer/src/screens/onboarding/copy.ts /build/app/renderer/src/screens/onboarding/
COPY app/renderer/src/screens/onboarding/Daylight.tsx app/renderer/src/screens/onboarding/first-run.css /build/app/renderer/src/screens/onboarding/
COPY app/renderer/src/screens/onboarding/daylight /build/app/renderer/src/screens/onboarding/daylight
COPY app/renderer/src/screens/onboarding/welcome /build/app/renderer/src/screens/onboarding/welcome
COPY app/renderer/src/screens/today/folderPose.ts /build/app/renderer/src/screens/today/
RUN DAYLENS_LOCAL_BUILD=1 NEXT_TELEMETRY_DISABLED=1 npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /srv
COPY --from=build --chown=node:node /build/web/.next/standalone ./
COPY --from=build --chown=node:node /build/web/.next/static ./web/.next/static
USER node
CMD ["node", "web/server.js"]
