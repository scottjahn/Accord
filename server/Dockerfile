# Accord multiplayer: the game's web pages and the turn server on one port.
# Build from the repository root:   docker build -f server/Dockerfile -t accord .
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Shared by the pages and the server, so a page left open across an update is told to reload.
ARG ACCORD_BUILD=dev
ENV ACCORD_BUILD=$ACCORD_BUILD
RUN npx vite build && npx vite build --ssr src/server/main.ts --outDir dist-server

# The server is one bundled file with no packages to install.
FROM node:24-alpine
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
RUN mkdir /data && chown node /data
ENV PORT=8080 DATA_DIR=/data PAGES_DIR=/app/dist NODE_ENV=production
VOLUME /data
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/api/hello || exit 1
CMD ["node", "dist-server/main.js"]
