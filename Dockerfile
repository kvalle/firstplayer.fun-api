# Node runs the TypeScript sources directly (type stripping), so there is no
# build step. SQLite is built into Node (node:sqlite), so no native modules.
FROM node:26-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/data/api.sqlite

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY src ./src

# /data is the volume for the SQLite file. Created here and owned by the
# non-root user, so a new named volume gets the same owner.
RUN mkdir /data && chown node:node /data
VOLUME /data

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "src/server.ts"]
