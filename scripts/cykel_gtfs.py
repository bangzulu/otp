#!/usr/bin/env python3
"""Sätter bikes_allowed i SL:s GTFS efter SL:s regler för cykel ombord, så att OTP kan planera "cykel ombord".

SL:s GTFS saknar bikes_allowed (OTP tolkar det som att cykel inte får tas med). Regler (sl.se, december 2026):
- Tvärbanan, Lidingöbanan och Roslagsbanan (bara de nya tågen X15p, vilket inte syns i GTFS): vanlig cykel utanför
  rusningstid och i mån av plats. Rusningstid = måndag–fredag 06–09 och 15–18. Helger hela dygnet.
- Pendeltåg: samma tider (enligt kommunernas cykelkartor och SL:s tidigare information).
- Tunnelbana, Spårväg City, Nockebybanan, Saltsjöbanan, buss och båt: inte med här (inte tillåtet eller oklart).
Inga elcyklar. Torsvik, Arninge och Roslags Näsby: inte gå på/av med cykel (kan inte uttryckas i GTFS).

En tur får bikes_allowed=1 om den inte är i trafik under rusningstid någon vardag den går, annars 2.

    python3 scripts/cykel_gtfs.py in.zip ut.zip
"""
import csv
import datetime as dt
import io
import sys
import zipfile

TILLATNA = {"40", "41", "43", "43X", "48",                 # pendeltåg
            "30", "31",                                     # Tvärbanan
            "21",                                           # Lidingöbanan
            "27", "27S", "28", "28S", "29"}                 # Roslagsbanan (bara X15p)
SL_AGENCY = "14010000000001001"
RUSNING = [(6 * 3600, 9 * 3600), (15 * 3600, 18 * 3600)]


def sek(t):
    h, m, s = t.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def las(z, namn):
    with z.open(namn) as f:
        return list(csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")))


def main(src, dst):
    z = zipfile.ZipFile(src)
    routes = {r["route_id"] for r in las(z, "routes.txt")
              if r["route_short_name"] in TILLATNA and r.get("agency_id", SL_AGENCY) == SL_AGENCY
              and r["route_type"] in ("100", "900")}
    trips = las(z, "trips.txt")
    kandidater = {t["trip_id"] for t in trips if t["route_id"] in routes}
    # vardagar per trafikdag (calendar_dates, ev. calendar)
    vardag = {}
    if "calendar_dates.txt" in z.namelist():
        for r in las(z, "calendar_dates.txt"):
            if r["exception_type"] == "1" and dt.date(int(r["date"][:4]), int(r["date"][4:6]), int(r["date"][6:])).weekday() < 5:
                vardag[r["service_id"]] = True
    if "calendar.txt" in z.namelist():
        for r in las(z, "calendar.txt"):
            if any(r[d] == "1" for d in ("monday", "tuesday", "wednesday", "thursday", "friday")):
                vardag[r["service_id"]] = True
    # turernas tidsfönster ur stop_times (strömmande, filen är stor)
    fonster = {}
    with z.open("stop_times.txt") as f:
        for r in csv.DictReader(io.TextIOWrapper(f, encoding="utf-8-sig")):
            tid = r["trip_id"]
            if tid not in kandidater:
                continue
            t = r["departure_time"] or r["arrival_time"]
            if not t:
                continue
            s = sek(t) % 86400 if sek(t) >= 86400 else sek(t)
            a, b = fonster.get(tid, (s, s))
            fonster[tid] = (min(a, s), max(b, s))
    ja = nej = 0
    for t in trips:
        if t["trip_id"] not in kandidater:
            t["bikes_allowed"] = t.get("bikes_allowed") or "2"
            continue
        a, b = fonster.get(t["trip_id"], (0, 86400))
        i_rusning = vardag.get(t["service_id"]) and any(a < hi and b > lo for lo, hi in RUSNING)
        t["bikes_allowed"] = "2" if i_rusning else "1"
        ja += not i_rusning
        nej += bool(i_rusning)
    falt = list(trips[0].keys())
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as ut:
        for namn in z.namelist():
            if namn == "trips.txt":
                buf = io.StringIO()
                w = csv.DictWriter(buf, fieldnames=falt, lineterminator="\n")
                w.writeheader()
                w.writerows(trips)
                ut.writestr(namn, buf.getvalue())
            else:
                with z.open(namn) as f, ut.open(namn, "w") as g:
                    while chunk := f.read(1 << 20):
                        g.write(chunk)
    print(f"cykel_gtfs: {ja} turer med cykel ombord, {nej} i rusningstid utan, av {len(kandidater)} på pendeltåg/Tvärbanan/Lidingöbanan/Roslagsbanan")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
