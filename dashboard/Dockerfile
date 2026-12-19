FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build

WORKDIR /app
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY dashboard/index.html dashboard/tsconfig*.json dashboard/vite.config.ts ./
COPY dashboard/src/ ./src/
RUN npm run build

FROM nginx:stable@sha256:d5792f71a9496b833bc08ea834a758c46e2b6a6306c10f4be926f38a656cdc1c

COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY infra/nginx/local-dashboard.conf /etc/nginx/conf.d/default.conf
COPY LICENSE /usr/share/doc/spanquarry/LICENSE
