#!/usr/bin/env bash
# Körs nattligt på NAS:en (cron, t.ex. 04:30 – efter att GitHub-bygget är klart).
# Hämtar ny image om det finns en och startar om OTP; annars händer ingenting.
set -euo pipefail
cd "$(dirname "$0")"
docker compose pull -q
docker compose up -d
docker image prune -f >/dev/null
