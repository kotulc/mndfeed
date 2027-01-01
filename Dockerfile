# The live server of a network. Your folder with mnd.yaml goes at /network; what must outlive a new version is in /data.
FROM node:24-alpine
RUN apk add --no-cache git
WORKDIR /app
COPY . .
RUN npm install --omit=dev --no-audit --no-fund
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4200 MND_DATA=/data MND_RUN_AS=1000
VOLUME /data
EXPOSE 4200
HEALTHCHECK CMD wget -qO- http://127.0.0.1:$PORT/health || exit 1
CMD ["node", "bin/mndfeed.mjs", "start", "--dir", "/network"]
