#!/usr/bin/env python3
"""Gör en liten GTFS med bara vissa trafikslag (standard: tunnelbana), för snabba testgrafer.
    python3 scripts/filtrera_gtfs.py in.zip ut.zip [route_type,...]"""
import csv, io, sys, zipfile

src, dst = sys.argv[1], sys.argv[2]
typer = set((sys.argv[3] if len(sys.argv) > 3 else "1,401").split(","))
z = zipfile.ZipFile(src)
def las(n):
    return list(csv.DictReader(io.TextIOWrapper(z.open(n), encoding="utf-8-sig"))) if n in z.namelist() else []
def skriv(zo, n, rader):
    if not rader: return
    b = io.StringIO(); w = csv.DictWriter(b, fieldnames=list(rader[0].keys()), lineterminator="\n"); w.writeheader(); w.writerows(rader)
    zo.writestr(n, b.getvalue())
routes = [r for r in las("routes.txt") if r["route_type"] in typer]
rid = {r["route_id"] for r in routes}
trips = [t for t in las("trips.txt") if t["route_id"] in rid]
tid = {t["trip_id"] for t in trips}
st = [s for s in las("stop_times.txt") if s["trip_id"] in tid]
sid = {s["stop_id"] for s in st}
stops = las("stops.txt")
foraldrar = {s["parent_station"] for s in stops if s["stop_id"] in sid and s.get("parent_station")}
stops = [s for s in stops if s["stop_id"] in sid or s["stop_id"] in foraldrar]
svc = {t["service_id"] for t in trips}
agencies = {r["agency_id"] for r in routes}
shapes_beh = {t["shape_id"] for t in trips}
with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zo:
    skriv(zo, "agency.txt", [a for a in las("agency.txt") if a["agency_id"] in agencies])
    skriv(zo, "routes.txt", routes); skriv(zo, "trips.txt", trips); skriv(zo, "stop_times.txt", st); skriv(zo, "stops.txt", stops)
    skriv(zo, "calendar.txt", [c for c in las("calendar.txt") if c["service_id"] in svc])
    skriv(zo, "calendar_dates.txt", [c for c in las("calendar_dates.txt") if c["service_id"] in svc])
    skriv(zo, "transfers.txt", [t for t in las("transfers.txt") if t["from_stop_id"] in sid and t["to_stop_id"] in sid and not t.get("from_trip_id")])
    skriv(zo, "feed_info.txt", las("feed_info.txt"))
    skriv(zo, "shapes.txt", [s for s in las("shapes.txt") if s["shape_id"] in shapes_beh])
print(f"{len(routes)} linjer, {len(trips)} turer, {len(stops)} hållplatser")
