#!/usr/bin/env python3
"""Rättar och kompletterar OSM-taggning innan OTP bygger grafen.

1. Hisspunkter på hisslinjer. Hissar inlagda som linje (way med highway=elevator, t.ex. 31671 och 31672 i
   Stadshagen) där linjens punkter OCKSÅ är taggade highway=elevator gör OTP till egna hisspunkter, så linjen
   hoppas över och stegfritt hittar ingen väg mellan planen. Vi tar bort highway=elevator från sådana punkter.

2. Perronger kopplas till rätt GTFS-hållplats. SL:s hållplatskoordinater ligger ofta några meter fel (Slussen:
   spår 1 ligger i GTFS på perrongen för spår 3–4), och OTP kopplar till närmaste gångväg. Perronger i OSM har
   ofta netex:quay:id:SE-SL=SE:001:Quay:<GTFS-stop_id>. Vi lägger GTFS-id:t i gtfs:stop_id, som build-config
   pekar ut i boardingLocationTags, så att OTP kopplar hållplatsen till just den perrongen.

3. Rulltrappor med okänd riktning. Nästan alla rulltrappor i Stockholm har conveying=reversible (riktningen
   växlar) eller conveying=yes. Står två eller fler sådana rulltrappor sida vid sida går i praktiken minst en åt
   varje håll, men en ensam rulltrappa kan gå åt fel håll när man kommer dit. Ensamma rulltrappor med okänd
   riktning får wheelchair=no, så att stegfri reseplanering hellre väljer hiss eller ett par rulltrappor
   (OTP straffar dem med inaccessibleStreetReluctance, men kan använda dem om inget annat finns).

    python3 scripts/fix_osm.py in.osm.pbf out.osm.pbf
"""
import math
import re
import sys

import osmium

OKAND_RIKTNING = {"reversible", "yes", "escalator"}
PAR_AVSTAND_M = 12      # mittpunkter närmare än så räknas som samma rulltrappsgrupp


def avstand(a, b):
    dy = (a[0] - b[0]) * 111_320
    dx = (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


class Insamling(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.hissnoder = set()
        self.rulltrappor = {}   # way-id -> (mittpunkt, conveying, nivå)

    def way(self, w):
        hw = w.tags.get("highway")
        if hw == "elevator" and len(w.nodes) >= 2 and w.nodes[0].ref != w.nodes[-1].ref:
            self.hissnoder.update(n.ref for n in w.nodes)
        if hw == "steps" and "conveying" in w.tags:
            try:
                pts = [(n.lat, n.lon) for n in w.nodes]
            except osmium.InvalidLocationError:
                return
            mitt = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
            self.rulltrappor[w.id] = (mitt, w.tags.get("conveying"), w.tags.get("level", ""))


def ensamma_rulltrappor(rulltrappor):
    """Rulltrappor med okänd riktning som inte har någon annan rulltrappa intill sig (samma nivåer)."""
    ensamma = set()
    lista = list(rulltrappor.items())
    for wid, (mitt, conv, niva) in lista:
        if conv not in OKAND_RIKTNING:
            continue
        grannar = [o for o, (m2, _, n2) in lista if o != wid and n2 == niva and avstand(mitt, m2) <= PAR_AVSTAND_M]
        if not grannar:
            ensamma.add(wid)
    return ensamma


def gtfs_ids(tags):
    ids = []
    for k, v in tags:
        if k.startswith("netex:quay:id"):
            ids += [re.sub(r"^.*Quay:", "", x.strip()) for x in v.split(";") if "Quay:" in x]
    return [i for i in ids if i.isdigit()]


class Fix(osmium.SimpleHandler):
    def __init__(self, writer, hissnoder, ensamma):
        super().__init__()
        self.w, self.hissnoder, self.ensamma = writer, hissnoder, ensamma
        self.hissar, self.perronger, self.trappor = [], 0, []

    def _med_gtfs(self, o):
        ids = gtfs_ids(o.tags)
        if not ids:
            return None
        self.perronger += 1
        tags = {t.k: t.v for t in o.tags}
        tags["gtfs:stop_id"] = ";".join(ids)
        return tags

    def node(self, n):
        if n.id in self.hissnoder and n.tags.get("highway") == "elevator":
            self.w.add_node(n.replace(tags={t.k: t.v for t in n.tags if t.k != "highway"}))
            self.hissar.append(n.id)
            return
        tags = self._med_gtfs(n)
        self.w.add_node(n.replace(tags=tags) if tags else n)

    def way(self, w):
        if w.id in self.ensamma:
            tags = {t.k: t.v for t in w.tags}
            tags["wheelchair"] = "no"
            tags["note:navet"] = "ensam rulltrappa med okänd riktning"
            self.trappor.append(w.id)
            self.w.add_way(w.replace(tags=tags))
            return
        tags = self._med_gtfs(w)
        self.w.add_way(w.replace(tags=tags) if tags else w)

    def relation(self, r):
        tags = self._med_gtfs(r)
        self.w.add_relation(r.replace(tags=tags) if tags else r)


def main(src, dst):
    ins = Insamling()
    ins.apply_file(src, locations=True)
    ensamma = ensamma_rulltrappor(ins.rulltrappor)
    writer = osmium.SimpleWriter(dst, overwrite=True)
    try:
        fix = Fix(writer, ins.hissnoder, ensamma)
        fix.apply_file(src)
    finally:
        writer.close()
    okanda = sum(1 for _, c, _ in ins.rulltrappor.values() if c in OKAND_RIKTNING)
    print(f"fix_osm: {len(fix.hissar)} hisspunkter på hisslinjer rättade; "
          f"{fix.perronger} perronger kopplade till GTFS-id (gtfs:stop_id); "
          f"{len(fix.trappor)} av {okanda} rulltrappor med okänd riktning är ensamma och räknas inte som stegfria")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
