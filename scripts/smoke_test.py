#!/usr/bin/env python3
"""Röktest: väntar tills OTP svarar och kräver minst en kollektivtrafikresa
Skärholmen -> T-Centralen i morgon kl 08."""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8080"
TIMEOUT = int(os.environ.get("SMOKE_TIMEOUT", "600"))

tz = ZoneInfo("Europe/Stockholm")
dep = (datetime.now(tz) + timedelta(days=1)).replace(hour=8, minute=0, second=0, microsecond=0)

QUERY = """
{
  planConnection(
    origin: { location: { coordinate: { latitude: 59.2771, longitude: 17.9069 } } }
    destination: { location: { coordinate: { latitude: 59.3313, longitude: 18.0596 } } }
    dateTime: { earliestDeparture: "%s" }
    first: 3
  ) {
    edges { node { start end legs { mode transitLeg route { shortName } from { name } to { name } } } }
  }
}
""" % dep.isoformat()


def post(query):
    req = urllib.request.Request(
        f"{BASE}/otp/gtfs/v1",
        data=json.dumps({"query": query}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


deadline = time.time() + TIMEOUT
while True:
    try:
        res = post(QUERY)
        break
    except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
        if time.time() > deadline:
            sys.exit(f"OTP svarade inte inom {TIMEOUT}s: {e}")
        time.sleep(5)

if res.get("errors"):
    sys.exit(f"GraphQL-fel: {json.dumps(res['errors'], ensure_ascii=False)}")

edges = res["data"]["planConnection"]["edges"]
transit = [e for e in edges if any(l["transitLeg"] for l in e["node"]["legs"])]
for e in edges:
    n = e["node"]
    legs = " → ".join(
        ((l["route"] or {}).get("shortName") or l["mode"]) if l["transitLeg"] else l["mode"].lower()
        for l in n["legs"]
    )
    print(f'{n["start"][11:16]}–{n["end"][11:16]}  {legs}')

if not transit:
    sys.exit("Inga resor med kollektivtrafik hittades – grafen saknar troligen GTFS.")
print(f"OK: {len(transit)} resor med kollektivtrafik.")

# Stegfritt via Stadshagen: hissarna 31660/31661 + 31671 måste finnas i grafen.
# Faller om hissrättningen (scripts/fix_osm.py) eller wheelchairAccessibility i router-config saknas.
WC = """
{
  planConnection(
    origin: { location: { coordinate: { latitude: 59.33605, longitude: 18.0148 } } }
    destination: { location: { coordinate: { latitude: 59.33166, longitude: 18.06169 } } }
    dateTime: { earliestDeparture: "%s" }
    preferences: { accessibility: { wheelchair: { enabled: true } } }
    first: 5
  ) {
    edges { node { legs { transitLeg from { name } steps { feature { __typename } } } } }
  }
}
""" % dep.isoformat()
res = post(WC)
if res.get("errors"):
    sys.exit(f"GraphQL-fel (stegfritt): {json.dumps(res['errors'], ensure_ascii=False)}")
via = [e for e in res["data"]["planConnection"]["edges"]
       if any(l["transitLeg"] and l["from"]["name"] == "Stadshagen" for l in e["node"]["legs"])
       and any((s.get("feature") or {}).get("__typename") == "ElevatorUse"
               for l in e["node"]["legs"] for s in (l.get("steps") or []))]
if not via:
    sys.exit("Stegfritt Kellgrensgatan → T-Centralen går inte via Stadshagen med hiss – "
             "kontrollera att make data körde fix_osm och att grafen är ombyggd.")
print(f"OK: stegfritt via Stadshagen med hiss ({len(via)} resor).")

# Stegfria byten där man måste ta hiss (förberäknade i build-config transferRequests). Saknas hissarna där blir
# stegfritt mycket längre än vanligt: Stockholm City → Kurhagsvägen 1 (Bro) ska kunna bytas i Kungsängen (43 → 557).
def langd(prefs):
    q = """{ planConnection(origin:{location:{coordinate:{latitude:59.33089,longitude:18.05875}}}
      destination:{location:{coordinate:{latitude:59.5598,longitude:17.71251}}}
      dateTime:{earliestDeparture:"%s"} first:3 %s) { edges { node { duration } } } }""" % (
        (dep.replace(hour=9)).isoformat(), prefs)
    r = post(q)
    d = [e["node"]["duration"] for e in (r.get("data") or {}).get("planConnection", {}).get("edges", [])]
    return min(d) if d else None
vanlig = langd("")
stegfri = langd("preferences:{accessibility:{wheelchair:{enabled:true}}}")
print(f"Stockholm City → Kurhagsvägen: vanlig {vanlig and vanlig // 60} min, stegfritt {stegfri and stegfri // 60} min")
if vanlig and stegfri and stegfri > vanlig * 1.3 + 600:
    print(f"::warning title=Stegfria byten::Stegfritt tar {stegfri // 60} min mot {vanlig // 60} min. "
          "Kontrollera hissar i transferRequests (build-config).")
