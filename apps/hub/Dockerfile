# DUDE-DevTools Hub container image (Phase 31C) — self-hosted, never run by DUDE-DevTools.
# Build (from the repo root):  docker build -f apps/hub/Dockerfile -t dude-devtools-hub .
# Run:    docker run -d --name dude-devtools-hub -p 127.0.0.1:47600:47600 -v dude-devtools-hub:/data dude-devtools-hub
# Setup:  docker exec dude-devtools-hub node /opt/dude-devtools-hub/dude-devtools-hub.cjs setup-token
# The Hub serves HTTPS with a self-signed certificate it creates under /data/config/tls;
# only publish the port beyond loopback deliberately (container bind mode listens on all interfaces).
#
# Text recognition (Milestone 985, PD-229): Tesseract (tesseract.js-core and the tessdata_fast English model) is inside dude-devtools-hub.cjs, so the image needs nothing else for OCR. An OCR child is a 512 MB class
# (it caps WebAssembly memory at 384 MB and reads at most 25 megapixels): give the container at least 1 GB (--memory 1g) so one child fits beside the Hub. The runtime user below has a passwd entry and a home directory (useradd -m), which
# the PDF page renderer's native canvas loader (Milestone 986) needs: without one it fails with uv_os_homedir ENOENT.
#
# Base image (Milestone 1028, PD-263): both stages are glibc (`node:24-slim`, Debian 12), no longer Alpine. The pinned upstream sqlite-vec `vec0.so` (the vector store, PD-255) and the onnxruntime-node
# embedding runtime (Milestone 1028) ship only glibc binaries and fail to load on musl. The image stages the verified `vec0.so` beside the bundle; the Hub loads it only after checking the same SHA-256 pin
# (apps/hub/src/db/sqlite-vec.ts), and a Hub without it simply reports vector search unavailable. `npm ci --ignore-scripts` also skips onnxruntime-node's postinstall download, which
# is not needed: the npm tarball itself ships the prebuilt napi binaries, so the build stage copies the linux/x64 ones into an ort-native side folder (the same layout hub:stage builds on Windows) beside the bundle,
# `/opt/dude-devtools-hub/ort-native/node_modules/{onnxruntime-node,onnxruntime-common}`. The bundle marks both external (scripts/build-hub.mjs); the embedding worker loads them from that folder, as root-owned read-only files.
#
# Transcription (Milestone 1030, PD-256): the whisper.cpp CLI is built in a cached first stage (`FROM node:24-slim AS whisper`) from the pinned commit 5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec (release b5907, MIT), CPU only,
# with the runtime-selected CPU backends (-DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON, the layout of the official Windows zip) and an $ORIGIN rpath so no LD_LIBRARY_PATH is needed. `whisper-cli` and its shared libraries land together in
# `/opt/dude-devtools-hub/dude-transcriber/` (root-owned, read-only), the Linux twin of the Windows `dude-transcriber/` side folder; the model is the opt-in, hash-pinned download into the data volume, not part of the image.
#
# Multi-stage: the whisper stage builds the transcriber; the build stage compiles the Hub and the Angular hub web build; the runtime stage carries only
# dude-devtools-hub.cjs and service/web, which the entrypoint serves through --web-root (the Hub's default web root lives under the data volume).
#
# Every workspace package.json must be copied before `npm ci` or the lockfile
# no longer matches; `npm run check:dockerfiles` enforces this.

FROM node:24-slim AS whisper
ARG WHISPER_REF=5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec
ARG JOBS=4
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git init . && git remote add origin https://github.com/ggml-org/whisper.cpp.git \
 && git fetch --depth 1 origin ${WHISPER_REF} && git checkout FETCH_HEAD && git log -1 --format='%H %cI %s' > /src/REF.txt
# CPU only, runtime-selected ISA backends (one libggml-cpu-<variant>.so each); every library is found beside whisper-cli through the $ORIGIN rpath.
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF -DGGML_OPENMP=OFF \
      -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON -DCMAKE_INSTALL_RPATH='$ORIGIN' \
 && cmake --build build -j ${JOBS} --target whisper-cli \
 && mkdir -p /out/dude-transcriber && cp build/bin/whisper-cli /out/dude-transcriber/ && find build -name '*.so*' -exec cp -P {} /out/dude-transcriber/ \; && cp /src/REF.txt /out/dude-transcriber/REF.txt

FROM node:24-slim AS build
WORKDIR /app
RUN npm install -g npm@11.19.0
COPY package.json package-lock.json .npmrc ./
COPY apps/collab-relay/package.json ./apps/collab-relay/package.json
COPY apps/desktop/package.json ./apps/desktop/package.json
COPY apps/device-agent/package.json ./apps/device-agent/package.json
COPY apps/hub/package.json ./apps/hub/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/agent-pipe/package.json ./packages/agent-pipe/package.json
COPY packages/api-client/package.json ./packages/api-client/package.json
COPY packages/collab-doc/package.json ./packages/collab-doc/package.json
COPY packages/collab-protocol/package.json ./packages/collab-protocol/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/crypto/package.json ./packages/crypto/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/hub-backup/package.json ./packages/hub-backup/package.json
COPY packages/persistence/package.json ./packages/persistence/package.json
COPY packages/sample-data/package.json ./packages/sample-data/package.json
COPY packages/savesphere/package.json ./packages/savesphere/package.json
COPY packages/savesphere-ai/package.json ./packages/savesphere-ai/package.json
COPY packages/savesphere-canvas/package.json ./packages/savesphere-canvas/package.json
COPY packages/savesphere-doc/package.json ./packages/savesphere-doc/package.json
COPY packages/savesphere-editor/package.json ./packages/savesphere-editor/package.json
COPY packages/savesphere-formula/package.json ./packages/savesphere-formula/package.json
COPY packages/savesphere-ink/package.json ./packages/savesphere-ink/package.json
COPY packages/savesphere-pdf/package.json ./packages/savesphere-pdf/package.json
COPY packages/savesphere-srs/package.json ./packages/savesphere-srs/package.json
COPY packages/shared-types/package.json ./packages/shared-types/package.json
COPY packages/sqlite-store/package.json ./packages/sqlite-store/package.json
COPY packages/sync/package.json ./packages/sync/package.json
COPY packages/tool-engine/package.json ./packages/tool-engine/package.json
COPY packages/tool-registry/package.json ./packages/tool-registry/package.json
COPY packages/validation/package.json ./packages/validation/package.json
RUN npm ci --ignore-scripts
# The pinned upstream sqlite-vec 0.1.9 Linux x64 (glibc) library, from the npm package of the same version, verified against the SHA-256 the Hub itself pins (checked by `npm run check:dockerfiles`).
RUN mkdir -p /opt/sqlite-vec && cd /opt/sqlite-vec && npm pack --silent sqlite-vec-linux-x64@0.1.9 \
 && tar -xzf sqlite-vec-linux-x64-0.1.9.tgz \
 && echo "5923730861b86c707cca5602b5f91092f9e52a46706dbc6e269fd4bb9c4498e8  package/vec0.so" | sha256sum -c -
# The Angular Hub configuration needs the whole source tree: generate:registry reads README.md, SECURITY.md,
# docs/, tests/ and build/ inputs besides apps/web and packages. .dockerignore keeps node_modules, dist and .git out.
COPY . .
RUN npm run build:hub-web
RUN node scripts/build-hub.mjs
# Precompress the web build (.br/.gz siblings) for the Hub's static handler; the runtime image has no web UI without it.
RUN node scripts/compress-static.mjs dist/hub-web/browser
# The embedding runtime's native side folder (Milestone 1028): package.json + dist + the linux/x64 binding and libonnxruntime.so.1 only (no other platform, no install scripts), and onnxruntime-common's CommonJS build.
RUN ORT=/out/ort-native/node_modules && mkdir -p $ORT/onnxruntime-node/bin/napi-v6/linux $ORT/onnxruntime-common/dist \
 && cp node_modules/onnxruntime-node/package.json $ORT/onnxruntime-node/ \
 && cp -r node_modules/onnxruntime-node/dist $ORT/onnxruntime-node/dist \
 && cp -r node_modules/onnxruntime-node/bin/napi-v6/linux/x64 $ORT/onnxruntime-node/bin/napi-v6/linux/x64 \
 && cp node_modules/onnxruntime-common/package.json $ORT/onnxruntime-common/ \
 && cp -r node_modules/onnxruntime-common/dist/cjs $ORT/onnxruntime-common/dist/cjs \
 && test -f $ORT/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node && test -f $ORT/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1
RUN test -f dist/hub-web/browser/index.html  && test -f dist/hub-web/browser/guest/index.html  && mkdir -p /out/service  && cp dist/hub/dude-devtools-hub.cjs /out/  && cp /opt/sqlite-vec/package/vec0.so /out/vec0.so  && cp -r dist/hub-web/browser /out/service/web

FROM node:24-slim
RUN groupadd -g 10001 dude && useradd -u 10001 -g dude -m dude  && mkdir -p /data /opt/dude-devtools-hub && chown dude:dude /data
COPY --from=build /out/ /opt/dude-devtools-hub/
COPY --from=whisper /out/dude-transcriber/ /opt/dude-devtools-hub/dude-transcriber/
COPY apps/hub/healthcheck.cjs /opt/dude-devtools-hub/healthcheck.cjs
USER dude
ENV DUDE_HUB_DATA_DIR=/data
VOLUME /data
EXPOSE 47600
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3   CMD ["node", "/opt/dude-devtools-hub/healthcheck.cjs"]
ENTRYPOINT ["node", "/opt/dude-devtools-hub/dude-devtools-hub.cjs", "run", "--bind", "container", "--web-root", "/opt/dude-devtools-hub/service/web"]
