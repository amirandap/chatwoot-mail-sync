FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/gmail/package.json packages/gmail/package.json
COPY packages/chatwoot/package.json packages/chatwoot/package.json
COPY packages/database/package.json packages/database/package.json
RUN npm install
COPY . .
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
ARG CONTAINER_PORT=8080
EXPOSE ${CONTAINER_PORT}
CMD ["node", "apps/api/dist/server.js"]
