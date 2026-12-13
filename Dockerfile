FROM node:22-alpine

# tzdata so TZ (set in compose.yaml) controls when daily files and highs/lows roll over.
RUN apk add --no-cache tzdata

WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public
COPY scripts ./scripts

ENV PORT=8080 \
    DATA_DIR=/data \
    NODE_ENV=production
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=60s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/api/latest >/dev/null || exit 1

CMD ["node", "server.js"]
