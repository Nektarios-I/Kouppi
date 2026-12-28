# The game server as on Render, for measuring on this computer only. See play.mjs.
FROM node:20-slim
RUN npm install -g pnpm@10.12.4
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile --filter @kouppi/server... --filter kouppi && pnpm exec turbo build --filter=@kouppi/server
ENV NODE_ENV=production PORT=4000 DATABASE_PATH=/tmp/k.db
CMD ["node", "apps/server/dist/server.js"]
