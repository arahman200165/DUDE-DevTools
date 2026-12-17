# dude-transcriber

The Hub's audio transcription sidecar (32-SS5, Milestone 1030, PD-256): the **whisper.cpp** command-line program `whisper-cli`, run as a short-lived child process by the Hub's transcription pipeline (`apps/hub/src/savesphere/ai/transcription/`). There is no source in this folder and **no binary is committed**: the Windows build is the official prebuilt release, fetched and hash-verified; the Docker image builds the same release from source.

## Pinned release

| | |
|---|---|
| Project | [ggml-org/whisper.cpp](https://github.com/ggml-org/whisper.cpp), MIT licence |
| Release | `b5907` |
| Commit | `5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec` |
| Windows asset | `whisper-bin-x64.zip` (official prebuilt CPU build, no GPU backends), 9,168,428 bytes |
| SHA-256 | `ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b` |

`npm run hub:transcriber` (`scripts/fetch-whisper.mjs`, part of `npm run hub:stage`) downloads the asset from `https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip`, verifies the size and SHA-256 (a mismatch fails the step and saves nothing; the spike's local copy is used only if it has exactly this hash), and extracts **only** the 13 files below from the zip's `Release/` folder into `build/vendor/dude-transcriber/` (git-ignored, like the other vendored binaries). Everything else in the zip (the other example programs, `llama.dll`, `parakeet*`, `SDL2.dll`, the test executables) is left out.

## The 13 files

- `whisper-cli.exe`
- `whisper.dll`, `ggml.dll`, `ggml-base.dll`
- all nine CPU backends: `ggml-cpu-alderlake.dll`, `ggml-cpu-cannonlake.dll`, `ggml-cpu-cascadelake.dll`, `ggml-cpu-haswell.dll`, `ggml-cpu-icelake.dll`, `ggml-cpu-sandybridge.dll`, `ggml-cpu-skylakex.dll`, `ggml-cpu-sse42.dll`, `ggml-cpu-x64.dll`

**Why every backend DLL ships.** The release is built with runtime-selected CPU backends (`GGML_BACKEND_DL`): `ggml` loads every `ggml-cpu-*.dll` it finds and scores each against the host CPU's instruction set (AVX2, AVX-512, AMX and so on), then uses the best match. The Hub cannot know which CPU a user's machine has, so a subset would run slowly (only `sse42` or `x64`) or, with a mismatched subset, fail to start. The set is about 9.3 MB; shipping all of it is the rule, never a subset.

## Where it lives

| Where | Path |
|---|---|
| Repository (after `npm run hub:transcriber`) | `build/vendor/dude-transcriber/whisper-cli.exe` |
| Staged Hub (`dist/hub-stage`) and installed Windows Hub | `<directory of dude-devtools-hub.exe>/dude-transcriber/whisper-cli.exe` |
| Docker image | `/opt/dude-devtools-hub/dude-transcriber/whisper-cli` |

**Windows layout.** `dude-transcriber/` sits beside the Hub executable, with the executable and every DLL **together** in that one folder, because `ggml` loads its CPU backends from the directory of the executable. `hub:stage` copies it, `service install` and `service update` replace the folder as a whole (so a stale backend never survives an update) and `service uninstall` and the installer's uninstaller remove it. It is optional in a staged directory, so an older stage still installs; a Hub without the folder cannot transcribe.

**Docker layout.** The glibc image (`node:24-slim`) builds the same pinned commit in a cached first `whisper` stage (`apps/hub/Dockerfile`): CPU only (`-DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON`, `-DBUILD_SHARED_LIBS=ON`), built with an `$ORIGIN` rpath so the program finds its libraries in its own folder and no `LD_LIBRARY_PATH` is needed. `whisper-cli` and every `*.so*` are copied side by side into `/opt/dude-devtools-hub/dude-transcriber/` as root-owned, read-only files, with a `REF.txt` recording the commit. `npm run check:dockerfiles` asserts the stage, the pinned commit, both backend flags and the final `COPY`. A source build takes several minutes; Docker caches the stage until the Dockerfile's stage text changes.

**No environment variable.** The Hub looks for the program only at the locations above (never `PATH`, never a configurable path), the same rule as `cloudflared.exe`, `vec0.dll` and the other sidecars.

## Models

The Whisper model weights (MIT licence) are not part of the sidecar or the image: they are the opt-in, SHA-256-pinned download into the Hub's data directory, owned by the transcription model assets module.

## Licence notices

- whisper.cpp and its bundled `ggml` library: MIT, Copyright (c) the ggml authors. The upstream licence text applies to the redistributed binaries.
- OpenAI Whisper model weights: MIT.
- The prebuilt Windows DLLs are not modified by DUDE-DevTools; the Linux build is unmodified upstream source at the pinned commit.
