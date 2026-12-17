#!/usr/bin/env python3
"""Gångväg mellan två hållplatser (t.ex. två spår på samma station), med steg och resesökets beskrivningar.
    python3 scripts/diag_gang.py <otp-graphql-url> <stop_id> <stop_id> [stegfritt]"""
import json, sys, urllib.request
url, a, b = sys.argv[1:4]
w = len(sys.argv) > 4
def plats(x):
    if "," in x:
        la, lo = x.split(",")
        return f"{{location:{{coordinate:{{latitude:{la},longitude:{lo}}}}}}}"
    return f'{{location:{{stopLocation:{{stopLocationId:"{x}"}}}}}}'
q = """query($w:Boolean!){ planConnection(origin:""" + plats(a) + """
 destination:""" + plats(b) + """ first:1 locale:"sv"
 modes:{directOnly:true direct:[WALK]} preferences:{accessibility:{wheelchair:{enabled:$w}}}){ edges{ node{ duration legs{ mode distance duration
 from{name stop{gtfsId}} to{name stop{gtfsId}}
 steps{ relativeDirection streetName distance lat lon feature{ __typename
   ... on ElevatorUse{from{name level} to{name level} verticalDirection}
   ... on EscalatorUse{from{name level} to{name level} verticalDirection}
   ... on StairsUse{from{name level} to{name level} verticalDirection} } } } } } routingErrors{code} } }"""
req = urllib.request.Request(url, data=json.dumps({"query": q, "variables": {"w": w}}).encode(), headers={"content-type": "application/json"})
d = json.load(urllib.request.urlopen(req, timeout=120))
pc = d.get("data", {}).get("planConnection") or {}
print("fel:", d.get("errors"), pc.get("routingErrors"))
for e in pc.get("edges", []):
    for l in e["node"]["legs"]:
        print(f"  {l['mode']} {l['distance']:.0f} m {l['duration']} s")
        for s in l["steps"]:
            print(f"     {s['relativeDirection']:<14} {str(s['streetName'])[:30]:<30} {s['distance']:5.0f} m  {(s['feature'] or {}).get('__typename','')} {json.dumps(s.get('navet'), ensure_ascii=False) if s.get('navet') else ''}")
