# Installing and building run on the build machine's own platform: their output, the static dist, is the
# same for every architecture, and running Node under QEMU for the arm64 image is slow and has crashed
# npm ci mid-install. Only the nginx stage below is built per platform.
FROM --platform=$BUILDPLATFORM node:24-alpine AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS test
COPY . .
RUN npm run verify
CMD ["npm", "run", "verify"]

FROM dependencies AS build
# Set by build-image.yml to the commit that triggered this image's build. Vite inlines any
# VITE_-prefixed env var into the bundle at build time, so the running app can report its own
# commit to AdminSettingsPage's update checker -- see backend/Dockerfile's matching GIT_SHA for
# why this is compared against the latest commit touching frontend/, not raw main HEAD.
ARG GIT_SHA=unknown
ENV VITE_GIT_SHA=$GIT_SHA
COPY . .
RUN npm run build

# ─── Production image (nginx) ─────────────────────────────────────────────────
# The frontend always calls same-origin /api/*; nginx reverse-proxies that to the backend
# container over the compose network (see nginx.conf). No build-time API URL needed.
# The one-container image (docker/Dockerfile) takes its app files, nginx.conf and nginx-config.sh from here.
FROM nginx:1.30-alpine AS runtime

# The most one upload may carry, in MB: compose passes the UPLOAD_MAX_MB in .env, which the backend reads too.
ENV UPLOAD_MAX_MB=512
COPY nginx.conf /etc/nginx/thingport/default.conf.template
COPY nginx-config.sh /docker-entrypoint.d/40-thingport-config.sh
# Written once here as well, so the config is whole where the script can't write it when the container starts.
RUN chmod 755 /docker-entrypoint.d/40-thingport-config.sh && /docker-entrypoint.d/40-thingport-config.sh
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
