#!/usr/bin/env bash
# Hämtar SL:s GTFS och klipper ut OSM för Stockholms län.
# GTFS kommer från navets datarelease (bangzulu/navet, hämtas från Trafiklab en gång per natt), så ingen nyckel behövs.
# Vill du hämta direkt från Trafiklab: GTFS_URL="https://opendata.samtrafiken.se/gtfs/sl/sl.zip?key=…"
# Resultat: work/sl-gtfs.zip, work/ul-gtfs.zip och work/stockholm.osm.pbf
set -euo pipefail
cd "$(dirname "$0")/.."

GTFS_URL="${GTFS_URL:-https://github.com/bangzulu/navet/releases/latest/download/gtfs.zip}"
# lon_min,lat_min,lon_max,lat_max – länet med lite marginal (Uppsala, Bålsta, Landsort, Grisslehamn)
OSM_BBOX="${OSM_BBOX:-17.0,58.6,19.6,60.3}"
OSM_URL="${OSM_URL:-https://download.geofabrik.de/europe/sweden-latest.osm.pbf}"

command -v osmium >/dev/null || { echo "osmium saknas: brew install osmium-tool (Mac) / apt install osmium-tool"; exit 1; }
mkdir -p cache work

# --- GTFS ---
# Hoppa över om filen är färskare än 20 h (FORCE=1 tvingar).
gtfs=work/sl-gtfs.zip
if [[ -z "${FORCE:-}" && -f "$gtfs" && -n "$(find "$gtfs" -mmin -1200)" ]]; then
  echo "GTFS är färsk (<20 h), hoppar över. FORCE=1 för att hämta ändå."
else
  echo "Hämtar SL GTFS (${GTFS_URL%%\?*})…"
  curl -fSL --retry 3 --compressed -o "$gtfs.tmp" "$GTFS_URL"
  python3 - "$gtfs.tmp" <<'PY'
import sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = set(z.namelist())
missing = {"stops.txt", "stop_times.txt", "trips.txt", "routes.txt"} - names
if missing or z.testzip():
    sys.exit(f"Trasig GTFS, saknar {missing}")
PY
  # Cykel ombord enligt SL:s regler (bikes_allowed per tur), se scripts/cykel_gtfs.py
  python3 scripts/cykel_gtfs.py "$gtfs.tmp" "$gtfs.cykel" && mv "$gtfs.cykel" "$gtfs.tmp" \
    || echo "::warning::cykel_gtfs misslyckades – ingen cykel ombord i grafen"
  mv "$gtfs.tmp" "$gtfs"
fi

# --- UL (Uppsala län): resor till Uppsala, Knivsta och Arlanda. Navet hämtar den en gång per vecka. ---
UL_URL="${UL_URL:-https://github.com/bangzulu/navet/releases/latest/download/ul-gtfs.zip}"
if curl -fsSL --retry 3 -o work/ul-gtfs.zip.tmp "$UL_URL" && python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).testzip()" work/ul-gtfs.zip.tmp; then
  mv work/ul-gtfs.zip.tmp work/ul-gtfs.zip
else
  rm -f work/ul-gtfs.zip.tmp
  [[ -f work/ul-gtfs.zip ]] || echo "::warning::UL:s GTFS saknas – grafen byggs utan UL"
fi

# --- OSM ---
echo "Hämtar Sverige-OSM (bara om Geofabrik har en nyare fil)…"
pbf=cache/sweden-latest.osm.pbf
if [[ -f "$pbf" ]]; then
  # Nås inte Geofabrik byggs grafen på den cachade filen i stället för att hela bygget faller
  if curl -fSL --retry 3 --retry-all-errors --retry-delay 20 -z "$pbf" -o "$pbf.tmp" "$OSM_URL"; then
    [[ -s "$pbf.tmp" ]] && mv "$pbf.tmp" "$pbf" || rm -f "$pbf.tmp"
  else
    echo "::warning::Geofabrik svarar inte – använder cachad OSM ($(date -r "$pbf" +%F))"
    rm -f "$pbf.tmp"
  fi
else
  curl -fSL --retry 3 -o "$pbf" "$OSM_URL"
fi

echo "Klipper ut Stockholms län ($OSM_BBOX)…"
osmium extract --bbox "$OSM_BBOX" --strategy complete_ways --overwrite \
  -o cache/stockholm-raw.osm.pbf "$pbf"

# Rätta och komplettera taggning (hisspunkter, perronger ↔ GTFS-id, ensamma rulltrappor), se scripts/fix_osm.py
PY="${PYTHON:-python3}"
if "$PY" -c "import osmium" 2>/dev/null; then
  # navets lägen (vilka hållplatser som är spår) för att koppla spårhållplatser till rätt perrong
  curl -fsSL --retry 3 -o work/navet-stops.json "${NAVET_STOPS_URL:-https://github.com/bangzulu/navet/releases/latest/download/stops.json}" || true
  "$PY" scripts/fix_osm.py cache/stockholm-raw.osm.pbf work/stockholm.osm.pbf $( [[ -s work/navet-stops.json ]] && echo work/navet-stops.json )
  # Index över hissar, rulltrappor och perronger för resesökets bytesbeskrivningar (web/byte.py)
  "$PY" scripts/stationer.py work/stockholm.osm.pbf work/stationer.json
else
  echo "VARNING: pyosmium saknas (kör via make data) – OSM används orättad, stegfritt kan missa hissar."
  cp cache/stockholm-raw.osm.pbf work/stockholm.osm.pbf
fi

ls -lh work/sl-gtfs.zip work/stockholm.osm.pbf
