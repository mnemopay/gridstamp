FROM node:20-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY dist/ dist/

EXPOSE 3201

ENV PORT=3201
ENV NODE_ENV=production

CMD ["node", "dist/mcp/server.js", "--http"]
