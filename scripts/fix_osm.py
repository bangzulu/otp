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

4. Perronger utan netex-id. För spårhållplatser (tunnelbana, pendeltåg, lokalbanor) som inte fick en perrong i
   steg 2 letar vi upp en perrong i OSM: först en med samma spårnummer (ref/local_ref), annars den enda
   spårperrongen inom 60 m (mittperrong som Skanstull), annars närmaste inom 25 m. Utan det kopplar OTP ofta
   hållplatsen till gatan ovanför en tunnelbanestation, och då försvinner hissar och rulltrappor ur resan.
   Kräver navets stops.json (lägen med linjer) som tredje argument.

5. Skrivfel i level, t.ex. "-.2" i stället för "-2" (Skanstull). OTP läser det som −0,2 och hissen kopplas inte.

6. Infartsparkeringar. Bara ett trettiotal parkeringar i länet är taggade park_ride i OSM (Kungsängen, Bro och
   många andra pendeltågsstationer saknas), och OTP använder bara sådana för bil + kollektivt. Allmänna
   parkeringar (amenity=parking, inte privata eller kundparkering, inte gatuparkering) inom 400 m från en
   spårstation (tunnelbana, pendeltåg, lokalbana) får park_ride=yes, och namnet "Infartsparkering <station>"
   om de saknar namn. Kräver navets stops.json.

    python3 scripts/fix_osm.py in.osm.pbf out.osm.pbf [stops.json]
"""
import json
import math
import re
import sys

import osmium

OKAND_RIKTNING = {"reversible", "yes", "escalator"}
PR_AVSTAND_M = 400      # parkering så här nära en spårstation blir infartsparkering
PR_EJ_ACCESS = {"private", "customers", "no", "permit", "delivery", "residents", "employees", "destination"}
PR_EJ_TYP = {"street_side", "lane", "on_kerb", "half_on_kerb", "carports", "garage_boxes", "layby", "sheds"}
PAR_AVSTAND_M = 12      # mittpunkter närmare än så räknas som samma rulltrappsgrupp


def avstand(a, b):
    dy = (a[0] - b[0]) * 111_320
    dx = (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def avstand_till_linje(p, pts):
    if len(pts) == 1:
        return avstand(p, pts[0])
    bast = float("inf")
    for a, b in zip(pts, pts[1:]):
        kx = 111_320 * math.cos(math.radians(a[0]))
        ax, ay, bx, by, px, py = 0, 0, (b[1] - a[1]) * kx, (b[0] - a[0]) * 111_320, (p[1] - a[1]) * kx, (p[0] - a[0]) * 111_320
        l2 = bx * bx + by * by
        t = max(0, min(1, (px * bx + py * by) / l2)) if l2 else 0
        bast = min(bast, math.hypot(px - t * bx, py - t * by))
    return bast


def inuti(p, pts):
    if len(pts) < 4 or pts[0] != pts[-1]:
        return False
    y, x, inne = p[0], p[1], False
    for (y1, x1), (y2, x2) in zip(pts, pts[1:]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inne = not inne
    return inne


class Insamling(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.hissnoder = set()
        self.rulltrappor = {}   # way-id -> (mittpunkt, conveying, nivå)
        self.perronger = {}     # way-id -> (punkter, refs, har_gtfs)
        self.parkeringar = {}   # ("n"/"w", id) -> mittpunkt, allmänna bilparkeringar utan park_ride

    def _parkering(self, typ, oid, tags, pts):
        if tags.get("amenity") != "parking" or tags.get("park_ride") or "park_and_ride" in (tags.get("parking") or ""):
            return
        if tags.get("access") in PR_EJ_ACCESS or tags.get("parking") in PR_EJ_TYP:
            return
        try:
            if int(tags.get("capacity", "99")) < 10:
                return
        except ValueError:
            pass
        if pts:
            self.parkeringar[(typ, oid)] = (sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))

    def node(self, n):
        if n.tags.get("amenity") == "parking":
            self._parkering("n", n.id, n.tags, [(n.location.lat, n.location.lon)])

    def way(self, w):
        hw = w.tags.get("highway")
        if w.tags.get("amenity") == "parking":
            try:
                self._parkering("w", w.id, w.tags, [(n.lat, n.lon) for n in w.nodes])
            except osmium.InvalidLocationError:
                pass
        if hw == "elevator" and len(w.nodes) >= 2 and w.nodes[0].ref != w.nodes[-1].ref:
            self.hissnoder.update(n.ref for n in w.nodes)
        if w.tags.get("railway") == "platform" or (w.tags.get("public_transport") == "platform" and
                                                     any(w.tags.get(k) == "yes" for k in ("subway", "train", "light_rail", "tram"))):
            try:
                pts = [(n.lat, n.lon) for n in w.nodes]
            except osmium.InvalidLocationError:
                return
            refs = set()
            for k in ("local_ref", "ref"):
                refs |= {x.strip() for x in (w.tags.get(k) or "").replace(",", ";").split(";") if x.strip()}
            self.perronger[w.id] = (pts, refs, bool(gtfs_ids(w.tags)))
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
    for k, v in (tags.items() if isinstance(tags, dict) else ((t.k, t.v) for t in tags)):
        if k.startswith("netex:quay:id"):
            ids += [re.sub(r"^.*Quay:", "", x.strip()) for x in v.split(";") if "Quay:" in x]
    return [i for i in ids if i.isdigit()]


def koppla_lagen(perronger, stops_json, redan):
    """GTFS-lägen på spår (utan netex-koppling) → OSM-perrong. Returnerar {way-id: [stop_id, …]}."""
    with open(stops_json, encoding="utf-8") as f:
        lagen = json.load(f)["lagen"]
    spar = [l for l in lagen if any(x.split(":")[0] in ("metro", "train", "tram") for x in l["linjer"]) and l["id"] not in redan]
    ut, grid = {}, {}
    for wid, (pts, refs, _) in perronger.items():
        c = pts[0]
        grid.setdefault((round(c[0], 2), round(c[1], 2)), []).append(wid)
    for l in spar:
        p = (l["lat"], l["lon"])
        kand = []
        for dy in (-0.01, 0, 0.01):
            for dx in (-0.01, 0, 0.01):
                for wid in grid.get((round(p[0] + dy, 2), round(p[1] + dx, 2)), []):
                    pts, refs, _ = perronger[wid]
                    d = 0 if inuti(p, pts) else avstand_till_linje(p, pts)
                    if d <= 120:
                        kand.append((d, wid, refs))
        if not kand:
            continue
        kand.sort()
        val = None
        if l.get("lage"):
            med_ref = [k for k in kand if l["lage"] in k[2]]
            if med_ref:
                val = med_ref[0][1]
        if not val:
            nara = [k for k in kand if k[0] <= 60]
            if len(nara) == 1:
                val = nara[0][1]
            elif kand[0][0] <= 25:
                val = kand[0][1]
        if val:
            ut.setdefault(val, []).append(l["id"])
    return ut


def infartsparkeringar(parkeringar, stops_json):
    """Allmänna parkeringar nära spårstationer → {("n"/"w", id): stationsnamn}."""
    with open(stops_json, encoding="utf-8") as f:
        lagen = json.load(f)["lagen"]
    grid = {}
    for l in lagen:
        if any(x.split(":")[0] in ("metro", "train", "tram") for x in l["linjer"]):
            grid.setdefault((round(l["lat"], 2), round(l["lon"], 2)), []).append(l)
    ut = {}
    for k, p in parkeringar.items():
        bast = None
        for dy in (-0.01, 0, 0.01):
            for dx in (-0.01, 0, 0.01):
                for l in grid.get((round(p[0] + dy, 2), round(p[1] + dx, 2)), []):
                    d = avstand(p, (l["lat"], l["lon"]))
                    if d <= PR_AVSTAND_M and (not bast or d < bast[0]):
                        bast = (d, l["namn"])
        if bast:
            ut[k] = bast[1]
    return ut


class Fix(osmium.SimpleHandler):
    def __init__(self, writer, hissnoder, ensamma, extra_gtfs=None, pr=None):
        super().__init__()
        self.w, self.hissnoder, self.ensamma, self.extra, self.pr = writer, hissnoder, ensamma, extra_gtfs or {}, pr or {}
        self.hissar, self.perronger, self.trappor, self.lagen, self.nivafel, self.infart = [], 0, [], 0, 0, 0

    def _infart(self, typ, o, tags):
        stn = self.pr.get((typ, o.id))
        if not stn:
            return tags
        tags = tags or (dict(o.tags) if isinstance(o.tags, dict) else {t.k: t.v for t in o.tags})
        tags["park_ride"] = "yes"
        tags.setdefault("name", f"Infartsparkering {stn}")
        tags["note:navet"] = f"infartsparkering, nära {stn}"
        self.infart += 1
        return tags

    def _med_gtfs(self, o):
        ids = gtfs_ids(o.tags)
        if not ids:
            return None
        self.perronger += 1
        tags = dict(o.tags) if isinstance(o.tags, dict) else {t.k: t.v for t in o.tags}
        tags["gtfs:stop_id"] = ";".join(ids)
        return tags

    def node(self, n):
        if n.id in self.hissnoder and n.tags.get("highway") == "elevator":
            self.w.add_node(n.replace(tags={t.k: t.v for t in n.tags if t.k != "highway"}))
            self.hissar.append(n.id)
            return
        tags = self._infart("n", n, self._med_gtfs(n))
        self.w.add_node(n.replace(tags=tags) if tags else n)

    def way(self, w):
        niva = w.tags.get("level") or ""
        if re.fullmatch(r"-\.\d", niva):
            tags = {t.k: t.v for t in w.tags}
            tags["level"] = "-" + niva[2:]
            self.nivafel += 1
            w = w.replace(tags=tags)
        if w.id in self.ensamma:
            tags = dict(w.tags) if isinstance(w.tags, dict) else {t.k: t.v for t in w.tags}
            tags["wheelchair"] = "no"
            tags["note:navet"] = "ensam rulltrappa med okänd riktning"
            self.trappor.append(w.id)
            self.w.add_way(w.replace(tags=tags))
            return
        tags = self._med_gtfs(w)
        if w.id in self.extra:
            tags = tags or (dict(w.tags) if isinstance(w.tags, dict) else {t.k: t.v for t in w.tags})
            befintliga = [x for x in tags.get("gtfs:stop_id", "").split(";") if x]
            tags["gtfs:stop_id"] = ";".join(befintliga + [x for x in self.extra[w.id] if x not in befintliga])
            self.lagen += len(self.extra[w.id])
        tags = self._infart("w", w, tags)
        self.w.add_way(w.replace(tags=tags) if tags else w)

    def relation(self, r):
        tags = self._med_gtfs(r)
        self.w.add_relation(r.replace(tags=tags) if tags else r)


class Netex(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.ids = set()

    def _t(self, o):
        self.ids.update(gtfs_ids(o.tags))

    def node(self, n): self._t(n)
    def way(self, w): self._t(w)
    def relation(self, r): self._t(r)


def main(src, dst, stops_json=None):
    ins = Insamling()
    ins.apply_file(src, locations=True)
    ensamma = ensamma_rulltrappor(ins.rulltrappor)
    extra, pr = {}, {}
    if stops_json:
        pr = infartsparkeringar(ins.parkeringar, stops_json)
        nx = Netex()
        nx.apply_file(src)
        extra = koppla_lagen(ins.perronger, stops_json, nx.ids)
    writer = osmium.SimpleWriter(dst, overwrite=True)
    try:
        fix = Fix(writer, ins.hissnoder, ensamma, extra, pr)
        fix.apply_file(src)
    finally:
        writer.close()
    okanda = sum(1 for _, c, _ in ins.rulltrappor.values() if c in OKAND_RIKTNING)
    print(f"fix_osm: {len(fix.hissar)} hisspunkter på hisslinjer rättade; "
          f"{fix.perronger} perronger kopplade till GTFS-id (gtfs:stop_id) via netex, {fix.lagen} spårlägen till på närhet/spårnummer; "
          f"{len(fix.trappor)} av {okanda} rulltrappor med okänd riktning är ensamma och räknas inte som stegfria; "
          f"{fix.nivafel} skrivfel i level rättade; {fix.infart} parkeringar nära spårstationer blev infartsparkeringar")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        sys.exit(__doc__)
    main(*sys.argv[1:])
