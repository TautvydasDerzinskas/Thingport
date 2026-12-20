#!/usr/bin/env bash
# Builds the one-container image from the checkout, the way app-image.yml builds it from the published images: the
# backend's and frontend's images first, then docker/Dockerfile on top of them. For your own machine's platform.
#
# Usage: scripts/build-single-image.sh [tag]     (thingport:local by default)
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tag=${1:-thingport:local}

docker build --tag thingport-backend:local "$root/backend"
docker build --tag thingport-frontend:local "$root/frontend"
docker build --tag "$tag" \
  --build-arg BACKEND_IMAGE=thingport-backend:local \
  --build-arg FRONTEND_IMAGE=thingport-frontend:local \
  "$root/docker"
echo "Built $tag: scripts/test-single-image.sh $tag checks it."
