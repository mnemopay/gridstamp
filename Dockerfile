# Multi-stage. The full node image is used (not -slim) because sharp,
# better-sqlite3 and onnxruntime-node are native and need python3/make/g++,
# which -slim does not ship - that is what broke `npm ci`.
#
# dist/ is built here rather than uploaded: it is gitignored, so `railway up`
# never includes it and a `COPY dist/` would fail.
FROM node:20 AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src/ src/
RUN npm run build

FROM node:20
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist

EXPOSE 3201
ENV PORT=3201
ENV NODE_ENV=production

CMD ["node", "dist/mcp/server.js", "--http"]
