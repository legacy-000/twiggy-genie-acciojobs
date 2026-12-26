FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY data ./data
USER node
EXPOSE 3000
CMD ["node", "--import", "tsx", "src/index.ts"]
