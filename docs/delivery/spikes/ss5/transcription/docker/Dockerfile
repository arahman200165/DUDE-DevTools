# Spike 1003: whisper.cpp for Linux musl on the Hub's own base family (apps/hub/Dockerfile uses node:24-alpine for build and runtime).
# Build:  docker build -f docker/Dockerfile --target out -o type=local,dest=build/linux-musl .     (artifacts only, nothing is added to the Hub image)
# Runtime check: see scripts/docker-run.sh
FROM node:24-alpine AS build
ARG WHISPER_REF=5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec
ARG JOBS=6
RUN apk add --no-cache build-base cmake git linux-headers
WORKDIR /src
RUN git init . && git remote add origin https://github.com/ggml-org/whisper.cpp.git \
 && git fetch --depth 1 origin ${WHISPER_REF} && git checkout FETCH_HEAD && git log -1 --format='%H %cI %s' > /src/REF.txt
# CPU only. Runtime CPU-feature backends (same layout as the official Windows zip): one ggml-cpu-<variant>.so per ISA level, chosen at load.
RUN cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=ON -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF -DGGML_OPENMP=OFF \
 && cmake --build build -j ${JOBS} --target whisper-cli \
 && mkdir -p /out/bin /out/lib \
 && cp build/bin/whisper-cli /out/bin/ && find build -name '*.so*' -exec cp -P {} /out/lib/ \; && cp /src/REF.txt /out/
FROM scratch AS out
COPY --from=build /out/ /
