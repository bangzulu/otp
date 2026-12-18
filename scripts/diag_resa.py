#!/usr/bin/env python3
"""Skriver ut gångsträckorna (byten) i en resa från OTP, med steg och hissar/rulltrappor.
    python3 scripts/diag_resa.py <otp-graphql-url> <lat,lon> <lat,lon> [stegfritt]"""
import json, sys, urllib.request


def avkoda(s):
    pts, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        for k in (0, 1):
            r = sh = 0
            while True:
                b = ord(s[i]) - 63; i += 1; r |= (b & 31) << sh; sh += 5
                if b < 32: break
            d = ~(r >> 1) if r & 1 else r >> 1
            if k == 0: lat += d
            else: lon += d
        pts.append((round(lat / 1e5, 6), round(lon / 1e5, 6)))
    return pts

url, a, b = sys.argv[1:4]
stegfritt = len(sys.argv) > 4
(la, lo), (lb, lob) = [map(float, x.split(",")) for x in (a, b)]
q = """query($a:CoordinateValue!,$b:CoordinateValue!,$c:CoordinateValue!,$d:CoordinateValue!,$w:Boolean!,$r:Reluctance!,$bc:Cost!){ planConnection(origin:{location:{coordinate:{latitude:$a,longitude:$b}}}
 destination:{location:{coordinate:{latitude:$c,longitude:$d}}} first:3 locale:"sv"
 preferences:{accessibility:{wheelchair:{enabled:$w}} street:{walk:{reluctance:$r boardCost:$bc}}}){ edges{ node{ duration generalizedCost legs{ mode transitLeg distance duration
 from{name lat lon stop{gtfsId platformCode}} to{name lat lon stop{gtfsId platformCode}} route{shortName}
 legGeometry{points length}
 steps{ relativeDirection streetName distance lat lon area
   feature{ __typename ... on ElevatorUse{from{name level} to{name level} verticalDirection}
     ... on EscalatorUse{from{name level} to{name level} verticalDirection}
     ... on StairsUse{from{name level} to{name level} verticalDirection}
     ... on Entrance{name publicCode entranceId} } } } } } } }"""
body = json.dumps({"query": q, "variables": {"a": la, "b": lo, "c": lb, "d": lob, "w": stegfritt, "r": 4.0 if stegfritt else 2.5, "bc": 300 if stegfritt else 600}}).encode()  # r/bc: samma som web/app.js
req = urllib.request.Request(url, data=body, headers={"content-type": "application/json"})
d = json.load(urllib.request.urlopen(req, timeout=150))
if "errors" in d: print(d["errors"]); sys.exit(1)
for n, e in enumerate(d["data"]["planConnection"]["edges"]):
    legs = e["node"]["legs"]
    print(f"--- Resa {n+1}: {e['node']['duration']//60} min, kostnad {e['node'].get('generalizedCost')}: " + " · ".join(
        l["mode"] + (l["route"]["shortName"] if l["route"] else "")
        + (f" ({l['from']['name']} {(l['from']['stop'] or {}).get('platformCode') or ''} → {l['to']['name']} {(l['to']['stop'] or {}).get('platformCode') or ''})" if l["route"] else "")
        for l in legs))
    for i, l in enumerate(legs):
        if l.get("navet"):
            print(f"  LEG {l['mode']}{l['route']['shortName'] if l['route'] else ''}: {json.dumps(l['navet'], ensure_ascii=False)}")
        if l["mode"] != "WALK":
            continue
        f, t = l["from"], l["to"]
        print(f"  BYTE {f['name']} {f['stop'] and f['stop']['platformCode']} → {t['name']} {t['stop'] and t['stop']['platformCode']}: "
              f"{l['distance']:.0f} m, {l['duration']} s, geometri {l['legGeometry']['length']} punkter, {len(l['steps'])} steg")
        print("     geometri:", avkoda(l["legGeometry"]["points"]))
        for s in l["steps"]:
            print(f"     {s['relativeDirection']:<14} {str(s['streetName'])[:40]:<40} {s['distance']:6.0f} m  {s['lat']:.6f},{s['lon']:.6f} {json.dumps(s['feature'], ensure_ascii=False) if s['feature'] else ''}")
            if s.get("navet"):
                print(f"       → {json.dumps(s['navet'], ensure_ascii=False)}")
