#!/usr/bin/env python3
"""Index över hissar, rulltrappor, trappor, uppgångar och perronger runt spårstationerna, ur OSM.

Resesöket (web/serve.py) använder indexet för att beskriva var ett byte sker: "Hiss upp mitt på perrongen
(spår 1 och 2)", "Rulltrappa ned i norra änden", med hissens beskrivning från OSM.

    python3 scripts/stationer.py work/stockholm.osm.pbf work/stationer.json
"""
import json
import math
import sys
from collections import defaultdict

import osmium

RADIE_M = 400   # bara saker inom så här långt från en station tas med
GRID = 0.005


def avstand(a, b):
    dy = (a[0] - b[0]) * 111_320
    dx = (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def r6(p):
    return [round(p[0], 6), round(p[1], 6)]


class H(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.stationer, self.perronger, self.hissar, self.rulltrappor, self.trappor, self.uppgangar = [], [], [], [], [], []
        self.gator = []   # (namn, punkter) för att namnge uppgångar efter gatan de ligger vid

    def node(self, n):
        t = n.tags
        if not t or not n.location.valid():
            return
        p = (n.location.lat, n.location.lon)
        if t.get("railway") == "station" or (t.get("public_transport") == "station" and t.get("railway")):
            self.stationer.append({"namn": t.get("name"), "p": r6(p)})
        if t.get("highway") == "elevator":
            self.hissar.append(self._hiss(f"n{n.id}", t, p))
        rw, ent = t.get("railway"), t.get("entrance")
        if rw in ("subway_entrance", "train_station_entrance") or (ent and ent != "yes" and (t.get("name") or t.get("ref"))):
            self.uppgangar.append({"id": f"n{n.id}", "p": r6(p), "namn": t.get("name"), "ref": t.get("ref"),
                                   "rullstol": t.get("wheelchair")})
        if t.get("railway") == "platform" or (t.get("public_transport") == "platform" and any(x.k.startswith("netex:quay") for x in t)):
            self.perronger.append(self._perrong(f"n{n.id}", t, [p]))

    def _hiss(self, id_, t, p):
        return {"id": id_, "p": r6(p), "niva": t.get("level") or t.get("level:ref"), "beskrivning": t.get("description"),
                "namn": t.get("name"), "ref": t.get("ref:operator_inventory") or t.get("ref")}

    def _perrong(self, id_, t, pts):
        try:
            lager = float(t.get("layer") or t.get("level") or 0)
        except ValueError:
            lager = 0.0
        return {"id": id_, "ref": t.get("local_ref") or t.get("ref"), "namn": t.get("name"), "lager": lager,
                "hallplatser": t.get("gtfs:stop_id", "").split(";") if t.get("gtfs:stop_id") else [],
                "pts": [r6(p) for p in pts]}

    def way(self, w):
        t = w.tags
        hw = t.get("highway")
        if t.get("name") and hw in ("primary", "secondary", "tertiary", "residential", "unclassified", "living_street",
                                    "pedestrian", "service", "trunk", "primary_link", "secondary_link") \
                or (t.get("name") and t.get("place") in ("square",)):
            try:
                self.gator.append((t.get("name"), [(n.lat, n.lon) for n in w.nodes]))
            except osmium.InvalidLocationError:
                pass
        intressant = hw in ("elevator", "steps") or t.get("railway") == "platform" or \
            (t.get("public_transport") == "platform" and t.get("gtfs:stop_id"))
        if not intressant:
            return
        try:
            pts = [(n.lat, n.lon) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        if not pts:
            return
        mitt = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
        if hw == "elevator":
            self.hissar.append(self._hiss(f"w{w.id}", t, mitt))
        elif hw == "steps" and "conveying" in t:
            self.rulltrappor.append({"id": f"w{w.id}", "a": r6(pts[0]), "b": r6(pts[-1]), "riktning": t.get("conveying"),
                                     "niva": t.get("level"), "ref": t.get("ref:operator_inventory") or t.get("ref"),
                                     "ensam": t.get("note:navet", "").startswith("ensam")})
        elif hw == "steps":
            if t.get("indoor") or t.get("tunnel") or t.get("level") or t.get("layer", "0").startswith("-"):
                self.trappor.append({"id": f"w{w.id}", "a": r6(pts[0]), "b": r6(pts[-1]), "niva": t.get("level"),
                                     "barnvagn": t.get("ramp:stroller") == "yes" or t.get("ramp") == "stroller"})
        else:
            self.perronger.append(self._perrong(f"w{w.id}", t, pts))


def main(src, dst):
    h = H()
    h.apply_file(src, locations=True)
    grid = defaultdict(list)
    for s in h.stationer:
        grid[(int(s["p"][0] / GRID), int(s["p"][1] / GRID))].append(s["p"])

    def nara(p):
        gy, gx = int(p[0] / GRID), int(p[1] / GRID)
        return any(avstand(p, q) <= RADIE_M for dy in (-1, 0, 1) for dx in (-2, -1, 0, 1, 2) for q in grid[(gy + dy, gx + dx)])

    def gata(p):
        bast, bd = None, 45
        for namn, pts in h.gator:
            if abs(pts[0][0] - p[0]) > 0.01:
                continue
            for a, b in zip(pts, pts[1:]):
                kx = 111_320 * math.cos(math.radians(a[0]))
                bx, by, px, py = (b[1] - a[1]) * kx, (b[0] - a[0]) * 111_320, (p[1] - a[1]) * kx, (p[0] - a[0]) * 111_320
                l2 = bx * bx + by * by
                t = max(0, min(1, (px * bx + py * by) / l2)) if l2 else 0
                d = math.hypot(px - t * bx, py - t * by)
                if d < bd:
                    bast, bd = namn, d
        return bast

    h.gator = [g for g in h.gator if nara(g[1][0])]
    uppgangar = [x for x in h.uppgangar if nara(x["p"])]
    for x in uppgangar:
        x["gata"] = gata(x["p"])

    ut = {
        "stationer": h.stationer,
        "perronger": [x for x in h.perronger if x["hallplatser"] or nara(x["pts"][0])],
        "hissar": [x for x in h.hissar if nara(x["p"])],
        "rulltrappor": [x for x in h.rulltrappor if nara(x["a"])],
        "trappor": [x for x in h.trappor if nara(x["a"])],
        "uppgangar": uppgangar,
    }
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(ut, f, ensure_ascii=False, separators=(",", ":"))
    print("stationer.json: " + ", ".join(f"{len(v)} {k}" for k, v in ut.items()))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
