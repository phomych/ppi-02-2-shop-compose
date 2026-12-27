# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
WORKDIR /app

# Усі залежності (потрібні для розробки та збірки)
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# Розробка
FROM deps AS dev
ENV NODE_ENV=development
COPY . .
USER node
EXPOSE 3000 9229
CMD ["node", "--watch", "src/server.ts"]

# Збірка TypeScript
FROM deps AS build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Лише production-залежності
FROM base AS prod-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM base AS production
ENV NODE_ENV=production
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
