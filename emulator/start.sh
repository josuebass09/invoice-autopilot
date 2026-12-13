#!/usr/bin/env bash
# Builds and starts AWS Emulator in Docker on https://127.0.0.1:9297 with an empty, in-memory state.
set -euo pipefail
PORT="${EMULATOR_PORT:-9297}"
RANGE="$((PORT + 1))-$((PORT + 20))" # ports for resources with their own endpoints

docker build -q -t aws-emulator "$(dirname "$0")" >/dev/null
docker rm -f aws-emulator >/dev/null 2>&1 || true
mkdir -p "$HOME/.aws/emulator"
docker run -d --name aws-emulator --user "$(id -u):$(id -g)" --memory=3g --memory-swap=3g \
  -p "127.0.0.1:$PORT:$PORT" -p "127.0.0.1:$RANGE:$RANGE" -e EMULATOR_LISTENER_PORT_RANGE="$RANGE" \
  -e HOME="$HOME" -v "$HOME/.aws/emulator:$HOME/.aws/emulator" \
  aws-emulator -p "$PORT" --telemetry off >/dev/null

for _ in $(seq 60); do
  curl -sf --cacert "$HOME/.aws/emulator/$PORT/ca.pem" "https://127.0.0.1:$PORT/__admin/health" >/dev/null 2>&1 && { echo "AWS Emulator ready on https://127.0.0.1:$PORT ($(docker run --rm aws-emulator -v | head -1))"; exit 0; }
  sleep 1
done
echo "AWS Emulator did not become healthy" >&2; docker logs aws-emulator | tail -20 >&2; exit 1
