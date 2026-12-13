# Spike 1003 results: whisper.cpp transcription sidecar (PD-256)

Date: 2026-12-13. Folder: `docs/delivery/spikes/ss5/transcription/`. Nothing outside this folder was modified; nothing was committed. Git-ignored here: `models/ bin/ build/ out/ *.wav *.bin *.log .tmp/ node_modules/` (the corpus WAVs, models and the binaries are re-creatable with the commands below).

## Verdicts

| Proof | Verdict | Basis |
|---|---|---|
| 1. whisper.cpp transcribes a 10-minute English recording at a recorded RTF on CPU (threads 4 and 8), WER, RSS, timestamped segments | **PASS** (clean synthetic proxy; real recordings OWED-LIVE-PASS) | base.en, 639.8 s of speech: RTF 0.049 to 0.084 at 8 threads and 0.065 to 0.109 at 4 threads (the spread is machine load, see Proof 1), WER 2.3 percent; small.en RTF 0.143 (8) and 0.192 (4), WER 1.7 percent; peak working set 465 to 478 MB (base.en), 934 to 942 MB (small.en); `-oj` JSON, SRT and VTT carry millisecond segment offsets |
| 2. Native container support, to confirm or reverse "no bundled ffmpeg" (PD-256) | **PD-256 CONFIRMED for the Hub on Linux/Docker as a narrow format list; PARTIALLY REVERSED in effect**: `m4a`, `mp4`, `webm`, `opus`, `amr`, `wma`, `aac` and `mkv` all fail natively | Works: WAV (PCM 8/16/float32, any rate or channels), AIFF, FLAC, MP3, Ogg Vorbis. Fails with exit 11: the rest. The Windows Hub can recover m4a/mp4/webm-Opus/AMR/WMA with the Windows-built-in Media Foundation transcoder (no new dependency), tested here; Ogg Opus (`.opus`, WhatsApp voice notes) and Linux/Docker have no such path |
| 3. Cancellation and resumption as a child process under the job-queue pattern | **PASS** | kill mid-run left no orphan; chunk-committed resume produced a transcript byte-for-byte identical to the uninterrupted chunked run (WER difference 0, timestamp drift 0 ms); resume overhead +1.4 s on a 37 s job |
| 4. Docker image path (Hub base image family), 512 MB cap | **PASS for base.en and base.en-q5_1; small.en FAILS the cap** (OOM-killed at model load) | musl source build of the same commit succeeded in `node:24-alpine` (5 min 55 s at `-j4`); base.en peak cgroup memory 449,019,904 bytes of the 536,870,912 cap (q5_1: 360,747,008); small.en exit 137, `OOMKilled=true` |
| 5. Service-account run | **BLOCKED-NEEDS-OWNER** (no elevation); clean-environment stand-in **PASS** | owner script `owner/run-as-service.ps1` (self context sanity-run here); the sidecar runs with a completely EMPTY environment, it needs no environment variable |

## Environment

| Item | Value |
|---|---|
| Host | Windows 11 Pro 10.0.26300, AMD Ryzen 9 5900X (24 logical cores, AVX2), Node 24.21, Docker 29.6.2 (Docker Desktop, WSL2) |
| Load | Other spikes ran on the same machine. Every timed run held the machine-wide bench lock (a wrapper script), but the lock does not stop unrelated activity: the first two benchmark rows ran while a `-j4` Docker build was also running, and repeating the same run later was 1.3 to 1.7 times faster (rows marked "rerun"). Quote ranges, not a single figure. |
| Engine, Windows | whisper.cpp release tag `b5907` (commit `5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec`, 2026-11-20), the official prebuilt **CPU-only** `whisper-bin-x64.zip` (no GPU backends in it; it ships runtime-selected CPU backends `ggml-cpu-<isa>.dll`). Not built with MSVC: the prebuilt zip was used. |
| Engine, Linux | the SAME commit built from source inside `node:24-alpine` (Alpine 3.25.0, musl, Node v24.24.0), CPU only, `-DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON` |
| Newer upstream | tag `v1.9.6` (2026-11-23) exists but has no prebuilt binaries attached; `b5907` is an ancestor of it. Pin `b5907`. |

## Reproduce

From the spike folder (Node 24, PowerShell 7 as `pwsh`, Docker):

```
gh release download b5907 -R ggml-org/whisper.cpp -p whisper-bin-x64.zip        # unzip into bin/b5907
curl -L -o models/ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin   # also base.en-q5_1, small.en
curl -L -o build/alice.txt https://www.gutenberg.org/cache/epub/11/pg11.txt
node scripts/make-script.mjs build/alice.txt corpus/script.txt 1900
powershell -File scripts/synth.ps1 -Text <abs>/corpus/script.txt -Out <abs>/corpus/speech-10min.wav
node scripts/wavtool.mjs noise corpus/speech-10min.wav corpus/speech-10min-snr10.wav 10 1     # and 0 for snr0
node scripts/run-bench.mjs corpus/speech-10min.wav clean base.en:8                 # one spec per call (timed)
node scripts/rescore.mjs                                                           # WER for every transcript -> out/scores.json
sh scripts/make-formats.sh && node scripts/formats.mjs                             # proof 2 (ffmpeg only inside Docker, to MAKE test files)
node scripts/chunked.mjs corpus/speech-10min.wav base.en 8 out/jobs/slice60 --chunk-sec 60 --slice   # proof 3
node scripts/kill-test.mjs corpus/speech-10min.wav base.en 8 60 4 tree out/jobs/kill-tree --slice    # then re-run chunked.mjs on the same dir
docker build -f docker/Dockerfile --build-arg JOBS=4 --target out -o type=local,dest=build/linux-musl .   # proof 4
docker build -f docker/Dockerfile.runtime -t ss5-transcription-runtime . && sh scripts/docker-run.sh base.en speech-10min.wav 4 base-en-t4-512m
powershell -File owner/run-as-service.ps1            # proof 5, ELEVATED, owner only
```

## Pinned artifacts

| Artifact | Source | Licence | Size (bytes) | SHA-256 |
|---|---|---|---|---|
| `whisper-bin-x64.zip` (b5907) | github.com/ggml-org/whisper.cpp/releases/tag/b5907 | MIT | 9,168,428 | `ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b` |
| whisper.cpp source (Linux build) | github.com/ggml-org/whisper.cpp @ `5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec` | MIT | n/a | commit hash |
| `ggml-base.en.bin` | huggingface.co/ggerganov/whisper.cpp @ `5359861c739e955e79d9a303bcbc70fb988958b1` | MIT (repo card) | 147,964,211 | `a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002` |
| `ggml-base.en-q5_1.bin` | same | MIT | 59,721,011 | `4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f` |
| `ggml-base.en-q8_0.bin` | same | MIT | 81,781,811 | `a4d4a0768075e13cfd7e19df3ae2dbc4a68d37d36a7dad45e8410c9a34f8c87e` (downloaded, not benchmarked: scope cut) |
| `ggml-small.en.bin` | same | MIT | 487,614,201 | `c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d` |
| `ggml-small.en-q5_1.bin` | same | MIT | 190,098,681 | `bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30` (downloaded, not benchmarked: scope cut) |
| Test text | gutenberg.org/cache/epub/11/pg11.txt (Alice's Adventures in Wonderland) | public domain | n/a | file `01b38ea4c710a84bc18d0bd41271a5a1a92b94e97b2812f4dece97d4a694725e` |

Each model's SHA-256 equals the Hugging Face LFS hash from the repo API. Models and binaries are untrusted data until hashed; the Hub must verify these hashes at download (PD-256 already says hash-pinned). The upstream model repository carries a `mit` licence tag; upstream OpenAI Whisper weights are MIT.

## Corpus (a CLEAN SYNTHETIC-SPEECH PROXY)

`corpus/script.txt` (1,869 words from Chapter I of Alice onward, quotes normalised, kept in the folder) read by Windows SAPI (`System.Speech`, voice "Microsoft David Desktop", rate 0) into a 16 kHz mono PCM16 WAV, 639.82 s. `speech-10min-snr10.wav` and `speech-10min-snr0.wav` add seeded white Gaussian noise at 10 dB and 0 dB SNR against the whole-file RMS (`scripts/wavtool.mjs noise`). This is synthetic, clean, single-speaker speech; **real noisy recordings (rooms, phones, accents, overlapping speakers) are an OWED-LIVE-PASS and real WER will be worse.**

Corpus artifact: the Gutenberg text has a row of 20 literal `*` characters that SAPI speaks as "asterisk". Whisper writes them as `*`, "asterisk" or noise ("asterous"), and in some runs falls into a repetition loop there and loses up to about 30 s of the real sentences that follow (seen in the Linux base.en run, in both noisy runs and one chunked run). So WER is reported two ways by `scripts/rescore.mjs`: `WER` over the whole script (spoken-asterisk tokens dropped from both sides) and `WER-cut` with the passage between "finished it off" and "for a few minutes to see" removed from both sides. The cut isolates engine and strategy effects from the artifact. The loop itself is a real whisper failure mode worth a guard (see amendments).

## Proof 1: speed, WER and memory (Windows, CPU, 639.82 s clean file)

`scripts/run-bench.mjs`, one run per call under the lock, `whisper-cli -oj`, wall time of the process, peak working set polled every 50 ms (`scripts/measure.ps1`). RTF = wall seconds / audio seconds.

| Model | Threads | Wall s | RTF | Peak working set MB | Peak commit MB | WER | WER-cut |
|---|---|---|---|---|---|---|---|
| base.en | 4 | 69.6 (loaded) / 41.8 (rerun) | 0.109 / 0.065 | 472 / 465 | 873 / 866 | 2.30% | 2.32% |
| base.en | 8 | 54.0 (loaded) / 31.2 (rerun) | 0.084 / 0.049 | 478 / 473 | 879 / 874 | 2.30% | 2.32% |
| base.en-q5_1 | 4 | 60.7 | 0.095 | 387 | 788 | 2.57% | 2.32% |
| small.en | 4 | 123.0 | 0.192 | 934 | 1335 | 1.71% | 1.77% |
| small.en | 8 | 91.8 | 0.143 | 939 | 1341 | 1.71% | 1.77% |
| base.en, noise 10 dB | 8 | 36.5 | 0.057 | 474 | 876 | 3.75% | 3.81% |
| base.en, noise 0 dB | 8 | 34.2 | 0.053 | 473 | 874 | 6.37% | 6.51% |
| small.en, noise 10 dB | 8 | 81.8 | 0.128 | 942 | 1344 | 2.20% | 2.26% |

Not run (scope cut by the coordinator's budget): base.en-q8_0, small.en-q5_1, q5_1 at 8 threads, q5_1 under noise. A lower-bitrate case was done as formats instead (Proof 2: MP3 at 32 kbit/s, 22 kHz, and Opus at 24 kbit/s through the Media Foundation route, 0 to 1.6 percent word difference from the WAV transcript on a 60 s slice).

- Threads: 8 threads was 1.3 to 1.35 times faster than 4 in same-regime pairs; do not expect linear scaling.
- Quantization: q5_1 is 60 MB against 148 MB, the same WER-cut on clean speech and 85 MB less resident (387 against 472 MB), with no speed penalty measured. Its noisy-speech behaviour was not measured.
- small.en is 1.3 to 1.7 times more accurate-per-error-count on noise (22 against 37 edits per 1,000 words at 10 dB) but needs 2 times the memory and 1.7 to 2.9 times the time (same-regime pairs).
- Whole-file memory grows with duration (Docker `memory.peak`, base.en, 4 threads: 30 s 296,341,504 bytes; 60 s 348,057,600; 300 s 415,965,184; 600 s 449,019,904). Whisper decodes the whole input; do not feed it hours at once (Proof 3 chunking).
- Output formats with timestamped segments: `-oj` (JSON: `transcription[].offsets.from/to` in milliseconds, `timestamps.from/to` as `HH:MM:SS,mmm`, `text` with a leading space), `-osrt`, `-ovtt`, `-otxt`, `-ocsv`, `-ojf` (with tokens). 105 segments for the 10 minute file (about 6 s each), no speaker labels. A segment is the natural `transcript` passage with a start time.
- Download sizes: base.en 147,964,211; base.en-q5_1 59,721,011; small.en 487,614,201 (table above).

## Proof 2: container formats

`scripts/make-formats.sh` encodes the first 60 s into 22 files with ffmpeg inside Docker (test tool only, never shipped); `scripts/formats.mjs` runs `whisper-cli -m base.en` on each and compares the transcript with the PCM WAV transcript. "Decoder" is always miniaudio (built into whisper-cli: WAV, FLAC, MP3, Ogg Vorbis; `--help` says "supported audio formats: flac, mp3, ogg, wav").

| Input | Result | Word difference vs WAV |
|---|---|---|
| WAV PCM16 16 kHz mono; PCM16 44.1 kHz stereo; float32 48 kHz stereo; PCM8 8 kHz mono | OK (resampled internally) | 0, 0, 1.0%, 2.1% |
| AIFF | OK | 0 |
| FLAC | OK | 0 |
| MP3 128 kbit/s; MP3 32 kbit/s 22 kHz | OK | 0, 1.0% |
| Ogg Vorbis | OK | 1.0% |
| MP3 stream inside an MP4 container | OK (the MP3 decoder finds the stream), do not rely on it | 0 |
| M4A / AAC (`aac-64k.m4a`, ipod brand, raw ADTS `.aac`) | FAIL, exit 11 | |
| MP4 with H.264 video + AAC audio | FAIL, exit 11 | |
| Opus in Ogg (`.opus`, `.ogg`) | FAIL, exit 11 | |
| WebM (Opus or Vorbis), Matroska (Opus) | FAIL, exit 11 | |
| AMR-NB, WMA, AC3 | FAIL, exit 11 | |

Exact error for every failure (stderr, repeated per file): `read_audio_data: failed to read audio data` then `error: failed to read audio file '<path>'` then `error: 1 input file(s) failed`; process exit code 11. The Linux musl build behaves identically (MP3, FLAC, Ogg Vorbis OK; M4A and WebM exit 11).

Windows-only no-dependency fix, tested (`scripts/mf-transcode.ps1`, Windows PowerShell 5.1, WinRT `Windows.Media.Transcoding.MediaTranscoder`, which is part of Windows): it converts to 16 kHz mono PCM16 WAV in about 0.5 s for 60 s of audio (AMR 1.6 s). Results: M4A OK, MP4(H.264+AAC) OK, WebM(Opus) OK (762 ms), AMR OK, WMA OK; raw Ogg Opus `.opus` FAILS (`CanTranscode` false). The transcripts of the converted files differ from the WAV transcript by 0, 0, 1.0%, 1.6%, 0 percent respectively (`scripts/mf-verify.mjs`). So on a Windows Hub the existing native-helper pattern (the SS4 `dude-recognizer` helper is C++/WinRT) can add an `audio-extract` command for almost every phone and video format without ffmpeg. Linux/Docker has no equivalent; there, audio the sidecar cannot read stays "needs audio extraction" (unless a client converts it first: a browser or Android WebView `decodeAudioData` route is plausible but was NOT tested here, OWED).

Verdict on PD-256: keep "no bundled ffmpeg" for now, but the "audio files and the audio tracks of containers the sidecar reads natively" scope is much narrower than the wording suggests: it excludes every video container and the two most common voice-recording formats (M4A from phones and Voice Memos, Ogg Opus from messaging apps). Say so, and add the Windows Media Foundation extraction as a Windows-Hub-only option that needs no new dependency, with a PD-140 entry. Bundling ffmpeg is not needed to ship, but it would be the only way to get Docker parity.

## Proof 3: cancellation and resumption

Shape (`scripts/kill-test.mjs`, `scripts/chunked.mjs`): pool process (the Hub) forks a worker (node, like the worker pool's `--internal-worker` child); the worker spawns `whisper-cli` per chunk. A chunk is committed only when its result is atomically renamed to `chunk-<i>.json`; a job directory plus a deterministic plan (a function of the samples) means a re-run of the same command resumes at the first missing chunk.

Findings:
1. **`--offset-t`/`--duration` alone is NOT a safe resume or chunk strategy.** Timestamps are absolute, but whisper still processes whole 30 s windows past `--duration` (a chunk's last segment ran to 63.8 s for a 60 s limit), so adjacent chunks duplicate text: 11 chunks of 60 s gave WER 9.86 percent (184 edits against 43 for a single pass). Trimming segments that start inside the next chunk (`from < chunkEnd - 300 ms`) is needed with that mode (implemented as the non-`--slice` merge; not separately scored here).
2. **WAV slicing is the strategy that works.** `--slice` cuts each chunk into its own WAV (own slicer, `lib.mjs writeWav`), transcribes it and shifts the segment offsets by the chunk start. 11 chunks of 60 s: WER 3.00 percent, WER-cut 2.76 percent against 2.32 percent for the single pass (cost of cutting mid-sentence), word-aligned timestamp drift against the single-pass transcript: median 255 ms, p95 1,016 ms (drift is dominated by segmentation differences, since JSON gives segment offsets only). Silence-snapped boundaries (nearest 300 ms quiet window within 4 s of the 30 s-aligned point, own energy scan): WER-cut 2.48 percent, drift median 226 ms, p95 927 ms (its whole-script WER 5.36 percent is the asterisk loop; see Corpus). Chunks of 60 s are an arbitrary test size; for the cap see amendments.
3. **Cost.** Single pass base.en 8 threads 31.2 s; sliced 60 s chunks 37.1 s (+5.9 s, +19 percent, one process and model load per chunk, about 0.5 s each); snapped 43.1 s (machine was busier).
4. **Cancellation with no orphans.** Kill the worker the way `worker-pool.ts` does on Windows (`taskkill /PID <worker> /T /F`) 2 s into chunk 5: worker exited, sidecar not running, 0 `whisper-cli` processes left, 4 chunk files committed, no half-written chunk file counted. The negative control (plain `child.kill()` on the worker only) ALSO left no sidecar 300 ms later (it was alive just before the kill), and killing the pool itself with `taskkill /F` (no `/T`) took the whole pool -> worker -> sidecar chain down within 1 s (`scripts/kill-pool.mjs`). This matches libuv behaviour (every child Node spawns without `detached` is placed in a kill-on-close job object owned by the spawner). Caveat: tested for this Node 24 process chain only; the Hub's pid-file sweep is still the right belt for a sidecar spawned detached or by a non-Node parent.
5. **Resume.** After the tree kill, re-running the same command printed `ran 7, skipped 4`; the merged transcript is identical to the uninterrupted sliced run (word WER A vs B 0, drift 0 ms over 1,874 matched words; whisper's output is deterministic here for the same slice and settings). Overhead: killed at 15 s (4 chunks done plus about 2 s of an abandoned fifth) + resume 23.5 s = 38.5 s against 37.1 s uninterrupted: +1.4 s (+3.8 percent), i.e. the abandoned partial chunk. Whatever chunk is in flight at the kill is lost; with 60 s chunks that is at most about one chunk (3 to 4 s at 8 threads).
6. A finished chunk leaves its `chunk-<i>.tmp.json` (whisper's raw output) on disk; the handler should delete it after committing.

## Proof 4: Docker, Hub base image, 512 MB cap

`apps/hub/Dockerfile` uses `node:24-alpine` for build and runtime (musl, user `dude` uid 10001 via `adduser`). Result:
- **The upstream Linux prebuilt (`whisper-bin-ubuntu-x64.tar.gz`) is glibc, so it is not usable on Alpine; whisper.cpp builds from source on musl without patches.** `docker/Dockerfile` (build stage on `node:24-alpine` with `build-base cmake git linux-headers`) took 5 min 55 s at `-j4` and produced `whisper-cli` (1,014,032 bytes) plus `libwhisper.so`, `libggml*.so` and 13 `libggml-cpu-<isa>.so` backends (22.3 MB total).
- ggml loads its CPU backends from the EXECUTABLE directory (a first run with the libs in a sibling `lib/` aborted: `GGML_ASSERT(device) failed`), so the executable and the `.so` files sit in one folder, `/opt/dude-devtools-hub/whisper` in `docker/Dockerfile.runtime`, with `LD_LIBRARY_PATH` set to it.
- Run: `docker run --memory 512m --memory-swap 512m`, user `dude`, model bind-mounted read-only at `/data/models` (the real Hub downloads it to the data volume), 639.82 s file, 4 threads, `memory.peak` read from the cgroup:

| Model | Exit | OOMKilled | Wall | Peak (cgroup memory.peak) | WER / WER-cut |
|---|---|---|---|---|---|
| base.en | 0 | false | 66.2 s (RTF 0.103) | 449,019,904 B (428 MiB) of 536,870,912 | 5.62% / 2.76% (the whole-script figure includes a repetition loop on the spoken asterisks, 30 s lost) |
| base.en-q5_1 | 0 | false | 61.8 s (RTF 0.097) | 360,747,008 B (344 MiB) | 3.11% / 2.43% |
| small.en | 137 | **true** | killed during load after 3.2 s | 536,870,912 (the cap) | none |

So base.en fits with 88 MB of margin, q5_1 with 176 MB, and small.en does not fit (it needs about 940 MB working set on Windows). The 1 GB container the Hub Dockerfile recommends for OCR leaves room for one such child, not two beside the Hub.
- Linux reads the same four formats (MP3, FLAC, Ogg Vorbis, WAV) and refuses M4A and WebM identically.

## Proof 5: service account

BLOCKED-NEEDS-OWNER (no elevation here). Owner command, in an ELEVATED PowerShell (it creates and deletes a temporary WinSW service under its own virtual account and a temporary scheduled task as LOCAL SERVICE, copies the installed Hub's WinSW wrapper read-only, and never touches the installed Hub, exactly like the SS4 recognizer script):

```
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Projects\DUDE\docs\delivery\spikes\ss5\transcription\owner\run-as-service.ps1"
```

It stages the CPU release folder, `ggml-base.en.bin` and a 20 s sample (needs `build\s20.wav`: `node scripts\wavtool.mjs slice corpus\speech-10min.wav build\s20.wav 0 20`, already made), runs `owner/probe.ps1` in each context (account, session, profile; then whisper-cli with the clean environment) and writes `owner\results\svc-service\`, `svc-localservice\` and `svc-overall.json`; please send them back. The script was sanity-run here in the non-elevated `self` context (`-Contexts self`): ran as the current user, session 1, whisper-cli exit 0 in 1,868 ms for 20 s, correct transcript.

Clean-environment stand-in (done): with the environment completely EMPTY (not even `SystemRoot`) `whisper-cli` ran and transcribed 20 s of audio (exit 0, 4 segments); with only `SystemRoot` the same. **No environment variable is needed.** It needs: an absolute `-m` model path, readable DLL folder, and a writable `-of` output path (the working directory is not used). Also run with `SystemRoot/windir/TEMP/TMP` only (the Hub worker allowlist style) via `measure.ps1 -CleanEnv` (CPU-variant runs below): exit 0.

## Footprint, licence, CPU requirements

- Windows runtime minimum (tested by copying only these): `whisper-cli.exe`, `whisper.dll`, `ggml.dll`, `ggml-base.dll` = 2,609,152 bytes, plus the CPU backends the build can choose among: 9 DLLs of 0.85 to 1.07 MB (9.3 MB). About 12 MB; the zip itself is 9.2 MB. Nothing else (no `SDL2.dll`, `llama.dll`, `parakeet`, the other tools) is needed by `whisper-cli`. The Linux side folder is 22.3 MB (can be trimmed to the ISA levels worth shipping).
- Licence: whisper.cpp MIT; models from the same repo carry `mit`; no GPU runtime. Add the whisper.cpp and Whisper-model MIT notices to the SEA's third-party file.
- Model on top: 60 MB (base.en-q5_1) or 148 MB (base.en), downloaded on opt-in; never in the installer.
- **Old CPUs.** The prebuilt picks a backend at load from the CPU's actual features; this machine reports `AVX = 1 | AVX2 = 1 | F16C = 1 | FMA = 1 | BMI2 = 1` and ran the `haswell` variant. `scripts/cpu-variants.mjs` copied the minimal runtime with exactly one backend and transcribed 20 s with base.en, 4 threads, clean environment: `x64` (baseline, no SSE4.2 or AVX) exit 0, 12.0 s; `sse42` exit 0, 12.0 s; `sandybridge` (AVX) exit 0, 6.6 s; `haswell` (AVX2) exit 0, 1.7 s; `skylakex` (AVX-512) exit `-1073740791` (illegal instruction, this CPU has no AVX-512) after 0.26 s. Conclusion: with ALL backend DLLs shipped, an old CPU without AVX still works (baseline `x64`) but is about 7 times slower on this chip (RTF about 0.6 on the 20 s sample vs 0.083); shipping only one or a few variants would crash on machines lacking that ISA. Ship every variant DLL, never a single one. Nothing in the CPU build needs a GPU.

## Recommended amendments

PD-256 (transcription):
- **Model.** Default `base.en` class: `base.en-q5_1` (60 MB, WER-cut 2.32 percent clean, 344 MiB in the 512 MB container, RTF 0.095 at 4 threads) when the Hub runs in Docker or the owner picks "small and fast"; `base.en` (148 MB, 2.30 percent clean, 3.8 percent at 10 dB SNR, 6.5 percent at 0 dB) for the Windows service; `small.en` (488 MB, 1.7 percent clean, 2.2 percent at 10 dB) as an opt-in "accurate" choice, Windows/native only, because it needs about 940 MB and does not fit the 512 MB worker class. Record the model in the processor version (PD-254).
- **Container scope.** State the exact native list: WAV, AIFF, FLAC, MP3 and Ogg Vorbis. M4A/AAC, Ogg Opus, WebM, MKV, MP4 and every video are "needs audio extraction". Add as an option, not a dependency: Windows Media Foundation extraction (tested above: M4A, MP4, WebM-Opus, AMR, WMA, not Ogg Opus) as a worker step before the sidecar; keep Docker as native-formats-only unless a PD-140 entry bundles an extractor. Optionally decode client-side to WAV (untested here).
- **Do not use `--offset-t/--duration` for chunks.** Resume by WAV-sliced chunks committed atomically; whisper's own 30 s windowing makes naive offsets duplicate text.
- **Failure guard.** Whisper can loop on repeated sounds ("asterisk, asterisk, ..." for a whole 30 s window, losing the real text that follows). The handler should flag a segment whose text is dominated by repeated tokens or lasts 25 s or more with few distinct words, and re-run only that window (a fresh chunk start moved the window and the text came back in a quick test in the container; no systematic fix was measured, so call this a recommendation to build, not a proven cure).
- **Sidecar footprint** about 12 MB on Windows plus 22 MB on Linux; every CPU backend must ship.
- **Limits (4 hours, 200 MB), sanity checked against measured RTF** (10-minute figures, linearly extrapolated and therefore NOT measured at that length): 4 h of speech at base.en takes about 12 to 20 minutes at 8 threads (RTF 0.049 to 0.084), 16 to 26 minutes at 4 threads, about 24 minutes in the 512 MB container (RTF 0.097 to 0.103), 34 to 46 minutes with small.en, and about 2.4 hours on a CPU without AVX (RTF 0.6). The time limit is not the problem. The size cap is inconsistent with the duration cap: 200 MB is only 1.7 hours of 16 kHz mono WAV but about 3.5 hours of 128 kbit/s MP3 and well over 4 hours of Opus or 64 kbit/s AAC; either state both limits as "the smaller of the two" or measure duration after the extractor. A wall-clock timeout per chunk, not per file, is the right kill. The memory cap is the real constraint: whole-file memory grows with duration (above), so chunk at 5 minutes or less in the 512 MB class (a 300 s chunk peaked at 415,965,184 bytes) and never stream a multi-hour file through one process.

PD-254 (pipeline):
- Chunk size for `ai.transcribe` is 5 minutes (was 30 minutes in the Resource-limits line), committed per chunk, resumable, idempotent on (item, content hash, processor version); the 30-minute figure would not fit the 512 MB class.
- Cancel kills the worker tree (`taskkill /T`), the in-flight chunk is lost, committed chunks are kept; at most one chunk of work is repeated (measured +1.4 s on a 37 s job).
- Queue concurrency 1 for `ai.transcribe` is right: base.en alone uses about 0.4 GB and 8 threads of 24.

PD-263 (catalogue):
- Dependency row: "whisper.cpp prebuilt `b5907` CPU (MIT, 9.2 MB zip, SHA-256 above) and a musl source build of commit `5eaee0cc` for the Docker image; models hash-pinned (base.en-q5_1, base.en, small.en)". Audit `transcription-completed` unchanged.
- The Docker image needs one more build stage (5 min 55 s at `-j4`; add cache), or a prebuilt layer, plus the model volume path; the SEA needs the side folder like `cloudflared`.

## Owed live passes

1. OWED-LIVE-PASS: real recordings (phone voice notes, meetings, noisy rooms, accents): WER and RTF; this spike used synthetic SAPI speech only.
2. OWED: service-account run (`owner/run-as-service.ps1`, elevated); LOCAL SERVICE and the Hub's virtual account.
3. OWED: a 2 to 4 hour file end to end through the chunked path (memory, RSS growth, RTF at length); only 10 minutes were measured and everything longer is extrapolated.
4. OWED: baseline-CPU (no AVX) real hardware; the no-AVX run here forced the baseline backend on an AVX2 chip.
5. OWED: client-side decode of M4A/Opus (Web Audio, Android) as a Docker-parity route; Windows Media Foundation extraction from inside the actual Hub service account.
6. OWED: base.en-q8_0, small.en-q5_1 and q5_1 under noise (downloaded, not run).
7. OWED: repetition-loop guard measurements on real audio.

## Files

`scripts/` (`measure.ps1`, `lib.mjs`, `run-bench.mjs`, `wer.mjs`, `rescore.mjs`, `compare.mjs`, `wavtool.mjs`, `synth.ps1`, `make-script.mjs`, `make-formats.sh`, `formats.mjs`, `mf-transcode.ps1`, `mf-verify.mjs`, `chunked.mjs`, `kill-test.mjs`, `kill-pool.mjs`, `cpu-variants.mjs`, `docker-run.sh`), `docker/Dockerfile`, `docker/Dockerfile.runtime`, `owner/run-as-service.ps1`, `owner/probe.ps1`, `corpus/script.txt`, and (git-ignored but regenerable) `out/bench/results.jsonl`, `out/scores.json`, `out/formats/formats.json`, `out/docker/results.jsonl`, `out/jobs/`.
