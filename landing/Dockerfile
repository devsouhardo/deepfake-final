# Build context is landing/ (not the repo root like backend/ and agent/ — this
# one shares no code with them).
FROM node:20-alpine AS build
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.33.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .

# Only the link-preview tags read this. Unset, they fall back to root-relative
# URLs — see the site-url plugin in vite.config.ts.
ARG SITE_URL=""
ENV SITE_URL=$SITE_URL
RUN pnpm build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
