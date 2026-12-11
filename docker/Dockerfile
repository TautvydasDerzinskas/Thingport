# The one-container image: the backend's and the frontend's images put together, with nginx in front and a Postgres of
# its own, run side by side by thingport-run.sh. app-image.yml builds it from the two images it has just published, so it
# holds exactly what they do; scripts/build-single-image.sh builds it from the checkout.
ARG BACKEND_IMAGE=thingport-backend:local
ARG FRONTEND_IMAGE=thingport-frontend:local

FROM ${FRONTEND_IMAGE} AS web

FROM ${BACKEND_IMAGE}
# Postgres 18, the major of the pg_restore already in the backend's image; tini to pass signals on and reap; bash for
# thingport-run.sh's wait -n.
RUN apk add --no-cache bash nginx postgresql18 tini

COPY --from=web /usr/share/nginx/html /usr/share/nginx/html
COPY --from=web /etc/nginx/thingport/default.conf.template /etc/nginx/thingport/default.conf.template
COPY --from=web /docker-entrypoint.d/40-thingport-config.sh /usr/local/bin/thingport-nginx-config.sh
COPY nginx.conf /etc/nginx/thingport/nginx.conf
COPY thingport-run.sh /usr/local/bin/thingport-run.sh

# The backend's entrypoint and the app read THINGPORT_SETUP; nginx-config.sh reads the other two. Port 8080, as nothing
# runs as root to take 80.
ENV THINGPORT_SETUP=single \
    NGINX_PORT=8080 \
    BACKEND_ADDRESS=127.0.0.1:8000
# Written once here as well, so the config is whole where the entrypoint can't write it when the container starts.
RUN chmod 755 /usr/local/bin/thingport-run.sh /usr/local/bin/thingport-nginx-config.sh \
  && thingport-nginx-config.sh /etc/nginx/thingport/default.conf.template /etc/nginx/thingport/site.conf

# This image's own commit and version, which the update checker and What's New read: the backend's image inside may be
# an earlier build, when a merge changed only the frontend. Not named as the settings they fill, as the backend's image
# already has a GIT_SHA, which would win. Without APP_VERSION, the version is the backend's.
ARG APP_GIT_SHA=unknown
ARG APP_VERSION=
ENV GIT_SHA=${APP_GIT_SHA} \
    THINGPORT_VERSION=${APP_VERSION}

EXPOSE 8080
# Through nginx and the backend to the database, on the port in nginx's config as written at the start, whatever
# NGINX_PORT said. The first start sets up the database and applies every migration.
HEALTHCHECK --interval=30s --timeout=10s --start-period=5m --retries=3 \
  CMD port=$(awk '$1 == "listen" { sub(";", "", $2); print $2; exit }' /etc/nginx/thingport/site.conf) && \
    wget -q -O /dev/null "http://127.0.0.1:${port:-8080}/api/health" || exit 1
ENTRYPOINT ["/sbin/tini", "--", "docker-entrypoint.sh"]
CMD ["thingport-run.sh"]
