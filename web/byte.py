"""Beskriver var hissar, rulltrappor och trappor i en resa finns, med hjälp av stationsindexet från OSM
(scripts/stationer.py → stationer.json).

serve.py lägger till fältet `navet` på varje gångsteg med hiss, rulltrappa eller trappa i OTP:s svar:
    {"text": "Hiss upp mitt på perrongen för spår 1 och 2", "beskrivning": "Hiss mellan biljetthall och spår 1 och 2.",
     "ref": "10161", "riktning_kan_vaxla": false}
Bara standardbiblioteket.
"""
import json
import math
import threading
import time
import urllib.request
from collections import defaultdict

GRID = 0.002


def avstand(a, b):
    dy = (a[0] - b[0]) * 111_320
    dx = (a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def till_meter(p, origo):
    return ((p[1] - origo[1]) * 111_320 * math.cos(math.radians(origo[0])), (p[0] - origo[0]) * 111_320)


def avstand_till_strack(p, a, b):
    o = a
    px, py = till_meter(p, o)
    bx, by = till_meter(b, o)
    l2 = bx * bx + by * by
    t = max(0.0, min(1.0, (px * bx + py * by) / l2)) if l2 else 0.0
    return math.hypot(px - t * bx, py - t * by)


def spar_text(ref):
    if not ref:
        return ""
    delar = [d.strip() for d in ref.replace(",", ";").split(";") if d.strip()]
    if not delar:
        return ""
    return " för spår " + (delar[0] if len(delar) == 1 else ", ".join(delar[:-1]) + " och " + delar[-1])


class Perrong:
    def __init__(self, d):
        self.id, self.ref, self.hallplatser, self.pts = d["id"], d.get("ref"), set(d.get("hallplatser") or []), d["pts"]
        self.lager = d.get("lager") or 0
        # Längdaxel: de två punkter som ligger längst isär
        a, b, langst = self.pts[0], self.pts[0], 0.0
        for i, p in enumerate(self.pts):
            for q in self.pts[i + 1:]:
                d_ = avstand(p, q)
                if d_ > langst:
                    a, b, langst = p, q, d_
        self.langd = langst
        ns = abs(a[0] - b[0]) * 111_320 >= abs(a[1] - b[1]) * 111_320 * math.cos(math.radians(a[0]))
        # Låg ände = södra/västra
        if (ns and a[0] > b[0]) or (not ns and a[1] > b[1]):
            a, b = b, a
        self.a, self.b, self.ns = a, b, ns

    def avstand(self, p):
        if len(self.pts) == 1:
            return avstand(p, self.pts[0])
        return min(avstand_till_strack(p, self.pts[i], self.pts[i + 1]) for i in range(len(self.pts) - 1))

    def lage(self, p):
        """'mitt på perrongen', 'i norra änden av perrongen' …"""
        if self.langd < 30:
            return "på perrongen"
        ax, ay = till_meter(self.b, self.a)
        px, py = till_meter(p, self.a)
        t = max(0.0, min(1.0, (px * ax + py * ay) / (ax * ax + ay * ay)))
        lag, hog = ("södra", "norra") if self.ns else ("västra", "östra")
        if t < 0.2:
            return f"i {lag} änden av perrongen"
        if t < 0.4:
            return f"i {lag} delen av perrongen"
        if t <= 0.6:
            return "mitt på perrongen"
        if t <= 0.8:
            return f"i {hog} delen av perrongen"
        return f"i {hog} änden av perrongen"


class Stationsindex:
    def __init__(self, data):
        self.perronger = [Perrong(p) for p in data.get("perronger", []) if p.get("pts")]
        self.av_hallplats = defaultdict(list)
        for p in self.perronger:
            for h in p.hallplatser:
                self.av_hallplats[h].append(p)
        self.grid = defaultdict(list)
        for typ in ("hissar", "rulltrappor", "trappor", "uppgangar"):
            for x in data.get(typ, []):
                p = x.get("p") or x["a"]
                self.grid[(int(p[0] / GRID), int(p[1] / GRID))].append((typ, x))
        self.pgrid = defaultdict(list)
        for p in self.perronger:
            q = p.pts[0]
            self.pgrid[(int(q[0] / GRID), int(q[1] / GRID))].append(p)

    def _nara(self, grid, p):
        gy, gx = int(p[0] / GRID), int(p[1] / GRID)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                yield from grid.get((gy + dy, gx + dx), ())

    def narmast(self, typ, p, max_m):
        bast, bd = None, max_m
        for t, x in self._nara(self.grid, p):
            if t != typ:
                continue
            d = avstand(p, x["p"]) if "p" in x else avstand_till_strack(p, x["a"], x["b"])
            if d < bd:
                bast, bd = x, d
        return bast

    def perrong(self, p, hallplatser):
        kandidater = [q for h in hallplatser for q in self.av_hallplats.get(h, [])]
        for q in sorted(kandidater, key=lambda q: q.avstand(p)):
            if q.avstand(p) <= 40:
                return q
        nara = [q for q in self._nara(self.pgrid, p) if q.avstand(p) <= 20]
        return min(nara, key=lambda q: q.avstand(p)) if nara else None

    def beskriv(self, steg, hallplatser, fran=None, till=None):
        f = steg.get("feature") or {}
        typ = f.get("__typename")
        if typ not in ("ElevatorUse", "EscalatorUse", "StairsUse") or steg.get("lat") is None:
            return None
        p = (steg["lat"], steg["lon"])
        ord_, osm = {
            "ElevatorUse": ("Hiss", self.narmast("hissar", p, 35)),
            "EscalatorUse": ("Rulltrappa", self.narmast("rulltrappor", p, 25)),
            "StairsUse": ("Trappa", self.narmast("trappor", p, 25)),
        }[typ]
        riktning = {"UP": " upp", "DOWN": " ned"}.get(f.get("verticalDirection"), "")
        ref_p = osm.get("p") or osm["a"] if osm else p
        perr = self.perrong(ref_p, hallplatser) or (self.perrong(osm["b"], hallplatser) if osm and "b" in osm else None)
        if not riktning and perr:
            # OTP vet inte riktningen (trappor och rulltrappor utan incline). Från en perrong under mark går man
            # upp och till den ned; från en perrong i marknivå till en gång under spåren tvärtom.
            under = perr.lager < 0 or not any(c == "-" for c in str((osm or {}).get("niva") or ""))
            if fran and fran in perr.hallplatser:
                riktning = " upp" if under else " ned"
            elif till and till in perr.hallplatser:
                riktning = " ned" if under else " upp"
        if perr:
            lage = f" {perr.lage(ref_p)}{spar_text(perr.ref)}"
        else:
            upp = self.narmast("uppgangar", ref_p, 80)
            lage = f" vid uppgång {upp['namn']}" if upp and upp.get("namn") else ""
        ut = {"text": f"{ord_}{riktning}{lage}"}
        if osm:
            if osm.get("beskrivning"):
                ut["beskrivning"] = osm["beskrivning"]
            if osm.get("ref"):
                ut["ref"] = osm["ref"]
            if typ == "EscalatorUse" and osm.get("riktning") in ("reversible", "yes"):
                ut["riktning_kan_vaxla"] = True
            if typ == "StairsUse" and osm.get("barnvagn"):
                ut["barnvagnsramp"] = True
        return ut


def annotera(svar, index):
    """Lägger till steg['navet'] i ett planConnection-svar. Returnerar antal beskrivna steg."""
    n = 0
    try:
        kanter = svar["data"]["planConnection"]["edges"]
    except (KeyError, TypeError):
        return 0
    for e in kanter or []:
        for leg in (e.get("node") or {}).get("legs") or []:
            hallplatser = [((leg.get(k) or {}).get("stop") or {}).get("gtfsId", "").split(":")[-1] for k in ("from", "to")]
            for s in leg.get("steps") or []:
                b = index.beskriv(s, [h for h in hallplatser if h], hallplatser[0] or None, hallplatser[1] or None)
                if b:
                    s["navet"] = b
                    n += 1
    return n


class Laddare:
    """Läser stationer.json från fil eller URL och läser om den var 6:e timme (indexet byggs om varje natt)."""

    def __init__(self, fil, url):
        self.fil, self.url, self.index, self.laddad = fil, url, None, 0.0
        self._lock = threading.Lock()

    def hamta(self):
        if self.index and time.time() - self.laddad < 6 * 3600:
            return self.index
        with self._lock:
            if self.index and time.time() - self.laddad < 6 * 3600:
                return self.index
            data = None
            try:
                with open(self.fil, encoding="utf-8") as f:
                    data = json.load(f)
            except (OSError, ValueError):
                if self.url:
                    try:
                        with urllib.request.urlopen(self.url, timeout=30) as r:
                            data = json.load(r)
                    except Exception as e:  # noqa: BLE001
                        print(f"stationer.json gick inte att hämta: {e}", flush=True)
            if data:
                self.index = Stationsindex(data)
                print(f"Stationsindex: {len(self.index.perronger)} perronger", flush=True)
                self.laddad = time.time()
            else:
                self.laddad = time.time() - 6 * 3600 + 600   # försök igen om 10 min
            return self.index
