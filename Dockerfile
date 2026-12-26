FROM node:24-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web ./web
COPY src/consent.ts ./src/consent.ts
RUN npm run build

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY data ./data
COPY --from=web /app/web/dist ./web/dist
USER node
EXPOSE 3000
CMD ["node", "--import", "tsx", "src/index.ts"]
