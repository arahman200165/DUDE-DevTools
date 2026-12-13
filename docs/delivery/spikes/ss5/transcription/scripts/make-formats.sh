#!/bin/sh
# Encodes a 60 s WAV slice into many container/codec combinations with ffmpeg in Docker (ffmpeg is a TEST-ONLY tool here, never shipped).
# usage: sh scripts/make-formats.sh   (from the spike folder; needs build/s60.wav, made by: node scripts/wavtool.mjs slice corpus/speech-10min.wav build/s60.wav 0 60)
set -e
W="$(pwd -W 2>/dev/null || pwd)"
export MSYS_NO_PATHCONV=1
F() { docker run --rm -v "$W/corpus/fmt:/o" -v "$W/build:/i:ro" --entrypoint ffmpeg linuxserver/ffmpeg:latest -hide_banner -loglevel error -y -i /i/s60.wav "$@"; }
F -c:a pcm_s16le -ar 16000 -ac 1 /o/pcm16-16k-mono.wav
F -c:a pcm_s16le -ar 44100 -ac 2 /o/pcm16-44k-stereo.wav
F -c:a pcm_f32le -ar 48000 -ac 2 /o/float32-48k-stereo.wav
F -c:a pcm_u8 -ar 8000 -ac 1 /o/pcm8-8k-mono.wav
F -c:a libmp3lame -b:a 128k /o/mp3-128k.mp3
F -c:a libmp3lame -b:a 32k -ar 22050 /o/mp3-32k-22k.mp3
F -c:a flac /o/flac.flac
F -c:a libvorbis -q:a 3 /o/vorbis.ogg
F -c:a libopus -b:a 24k /o/opus-24k.opus
F -c:a libopus -b:a 24k -f ogg /o/opus-in-ogg.ogg
F -c:a aac -b:a 64k /o/aac-64k.m4a
F -c:a aac -b:a 64k -f ipod /o/aac-64k-ipod.m4a
F -c:a aac -b:a 64k -f adts /o/aac-adts.aac
F -f lavfi -i color=c=black:s=320x240:r=10 -shortest -c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 64k /o/h264-aac.mp4 2>/dev/null || true
F -c:a libopus -b:a 24k -f webm /o/opus.webm
F -c:a libvorbis -f webm /o/vorbis.webm
F -c:a libopus -b:a 24k -f matroska /o/opus.mkv
F -c:a libmp3lame -b:a 64k -f mp4 /o/mp3-in-mp4.mp4
F -c:a amr_nb -ar 8000 -ac 1 /o/amr-nb.amr
F -c:a wmav2 /o/wma.wma
F -c:a pcm_s16le -f aiff /o/aiff.aiff
F -c:a ac3 /o/ac3.ac3
ls -l corpus/fmt
