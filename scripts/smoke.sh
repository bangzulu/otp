#!/usr/bin/env bash
# Startar OTP utan realtid, kör smoke_test.py och städar upp.
#   make smoke                         -> testar work/ med bas-imagen
#   make smoke SMOKE_IMAGE=otp:ci      -> testar en färdig image (grafen inbakad)
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=otp-smoke
PORT="${SMOKE_PORT:-8081}"
HEAP="${SERVE_HEAP:-5g}"
STATIC="$PWD/config/router-config.static.json:/var/opentripplanner/router-config.json:ro"

if [[ -n "${SMOKE_IMAGE:-}" ]]; then
  args=(-v "$STATIC" "$SMOKE_IMAGE")
else
  # Docker Desktop (Mac) klarar inte fil-mount inuti en mountad katalog – kopiera in i stället.
  # Kör `make serve` (eller `make router`) efteråt för att få tillbaka realtidskonfigen.
  cp config/router-config.static.json work/router-config.json
  args=(-v "$PWD/work:/var/opentripplanner" "${OTP_IMAGE:?}")
fi

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -p "$PORT:8080" -e "JAVA_TOOL_OPTIONS=-Xmx$HEAP" \
  "${args[@]}" --load --serve >/dev/null

ok=0
trap '[[ $ok == 1 ]] || docker logs --tail 80 "$NAME" >&2; docker rm -f "$NAME" >/dev/null' EXIT
python3 scripts/smoke_test.py "http://localhost:$PORT"
ok=1
