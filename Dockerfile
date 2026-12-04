FROM node:24.23.0-bookworm-slim
ENV COREPACK_HOME=/opt/corepack NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable
COPY package.json pnpm-lock.yaml ./
RUN npm_config_nodedir=/usr/local pnpm install --frozen-lockfile \
    && pnpm exec playwright install --with-deps --only-shell chromium \
    && chmod -R a+rX /opt/playwright-browsers \
    && rm -rf /var/lib/apt/lists/*
COPY . .
RUN pnpm build && install -d -o node -g node -m 0700 /var/lib/micro-erp \
    && chown -R node:node .next
ENV NODE_ENV=production MICRO_ERP_DATA_DIR=/var/lib/micro-erp
USER node
EXPOSE 3000
CMD ["sh", "-c", "./node_modules/.bin/tsx scripts/migrate.ts && exec ./node_modules/.bin/next start --hostname 0.0.0.0"]
