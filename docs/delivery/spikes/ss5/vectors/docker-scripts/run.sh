#!/bin/sh
# usage: docker-scripts/run.sh <image> <label> [env assignments...]   e.g. run.sh node:24-alpine alpine-native PKG=onnxruntime-node PROVIDER=cpu
# Builds nothing: it starts the stock base image with --memory 512m --memory-swap 512m, creates uid 10001 `dude` with a home (as apps/hub/Dockerfile does), runs container-test.sh as that user.
IMAGE=$1; LABEL=$2; shift 2
HERE=$(pwd -W 2>/dev/null || pwd)
case "$IMAGE" in *alpine*) MKUSER="addgroup -g 10001 dude && adduser -D -u 10001 -G dude dude";; *) MKUSER="groupadd -g 10001 dude && useradd -u 10001 -g dude -m dude";; esac
ENVARGS=""; for e in "$@"; do ENVARGS="$ENVARGS -e $e"; done
MSYS_NO_PATHCONV=1 docker run --rm --memory 512m --memory-swap 512m $ENVARGS -v "$HERE:/spike:ro" "$IMAGE" sh -c "$MKUSER && su dude -s /bin/sh -c 'sh /spike/docker-scripts/container-test.sh'" 2>&1 | tee "out/docker-$LABEL.log"
