#!/bin/sh
# Films the purchases and builds demo/out/demo.mp4. Needs Docker, ANTHROPIC_API_KEY, and an earlier `npm ci`.
set -e
cd "$(dirname "$0")/.."
PW=mcr.microsoft.com/playwright:v1.57.0-noble
rm -rf demo/out && mkdir -p demo/out
docker run --rm --ipc=host ${ENV_FILE:+--env-file "$ENV_FILE"} ${ANTHROPIC_API_KEY:+-e ANTHROPIC_API_KEY} -v "$PWD:/w" -w /w $PW node demo/record.ts
for f in demo/out/*.webm; do
  name=$(basename "$f" .webm | sed 's/plain-replay/plain/; s/buy-once/gated/')
  mkdir -p "demo/out/$name"
  docker run --rm -v "$PWD:/w" -w /w --entrypoint ffmpeg linuxserver/ffmpeg -loglevel error -i "$f" -vf fps=10 -q:v 2 "demo/out/$name/%04d.jpg"
done
docker run --rm --ipc=host -v "$PWD:/w" -w /w $PW node demo/render.ts
docker run --rm -v "$PWD:/w" -w /w --entrypoint ffmpeg linuxserver/ffmpeg -loglevel error -y -framerate 10 -i demo/out/frames/%05d.jpg -r 30 -c:v libx264 -crf 20 -pix_fmt yuv420p -movflags +faststart demo/out/demo.mp4
