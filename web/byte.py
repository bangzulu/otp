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

    def fraktion(self, p):
        """0 = södra/västra änden, 1 = norra/östra."""
        ax, ay = till_meter(self.b, self.a)
        px, py = till_meter(p, self.a)
        l2 = ax * ax + ay * ay
        return max(0.0, min(1.0, (px * ax + py * ay) / l2)) if l2 else 0.5

    def framat(self, p, tag):
        """Läge räknat i tågets färdriktning: 0 = tågets bakre ände av perrongen, 1 = främre. None om okänt."""
        if not tag or self.langd < 30:
            return None
        ax, ay = till_meter(self.b, self.a)
        vx, vy = tag
        nv, na = math.hypot(vx, vy), math.hypot(ax, ay)
        if not nv or not na:
            return None
        cos = (vx * ax + vy * ay) / (nv * na)
        if abs(cos) < 0.5:          # tåget går inte längs perrongen enligt geometrin: hoppa över
            return None
        t = self.fraktion(p)
        return t if cos > 0 else 1 - t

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
        self.stationer = data.get("stationer", [])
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

    def samma_perrong(self, a, b):
        pa, pb = {p.id for p in self.av_hallplats.get(a, [])}, {p.id for p in self.av_hallplats.get(b, [])}
        return bool(pa & pb)

    def uppgang_for(self, geometri):
        """Uppgången som gångvägen passerar (närmast linjen, inom 20 m), med väderstreck och gata."""
        if len(geometri) < 2:
            return None
        bast, bd = None, 20.0
        sett = set()
        for q in geometri[:: max(1, len(geometri) // 60)] + [geometri[-1]]:
            for t, x in self._nara(self.grid, q):
                if t != "uppgangar" or x["id"] in sett:
                    continue
                sett.add(x["id"])
                d = min(avstand_till_strack(x["p"], a, b) for a, b in zip(geometri, geometri[1:]))
                if d < bd:
                    bast, bd = x, d
        if not bast:
            return None
        st = min(self.stationer, key=lambda s_: avstand(s_["p"], bast["p"]), default=None)
        streck = ""
        if st and 35 < avstand(st["p"], bast["p"]) < 500:
            dx, dy = till_meter(bast["p"], st["p"])
            streck = ("norra" if dy > 0 else "södra") if abs(dy) >= abs(dx) else ("östra" if dx > 0 else "västra")
        gata = bast.get("gata") or (bast.get("namn") if bast.get("namn") and (not st or bast.get("namn") != st.get("namn")) else None)
        if streck and gata:
            return f"{streck} uppgången ({gata})"
        if streck:
            return f"{streck} uppgången"
        return f"uppgång {gata}" if gata else None

    def beskriv(self, steg, hallplatser, fran=None, till=None, tag_fran=None, tag_till=None, utan_perrong=False):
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
        perr = None if utan_perrong else (self.perrong(ref_p, hallplatser) or (self.perrong(osm["b"], hallplatser) if osm and "b" in osm else None))
        if not riktning and perr:
            # OTP vet inte riktningen (trappor och rulltrappor utan incline). Från en perrong under mark går man
            # upp och till den ned; från en perrong i marknivå till en gång under spåren tvärtom.
            under = perr.lager < 0 or not any(c == "-" for c in str((osm or {}).get("niva") or ""))
            if fran and fran in perr.hallplatser:
                riktning = " upp" if under else " ned"
            elif till and till in perr.hallplatser:
                riktning = " ned" if under else " upp"
        f_tag, sida = None, None
        if perr and fran and fran in perr.hallplatser:
            f_tag, sida = perr.framat(ref_p, tag_fran), "fran"
        elif perr and till and till in perr.hallplatser:
            f_tag, sida = perr.framat(ref_p, tag_till), "till"
        if perr:
            lage = f" {perr.lage(ref_p)}{spar_text(perr.ref)}"
        else:
            upp = self.narmast("uppgangar", ref_p, 80)
            st = min(self.stationer, key=lambda s_: avstand(s_["p"], ref_p), default=None) if upp else None
            if upp and upp.get("gata"):
                lage = f" vid uppgången mot {upp['gata']}"
            elif upp and upp.get("namn") and not (st and st.get("namn") == upp["namn"]):
                lage = f" vid uppgång {upp['namn']}"
            else:
                lage = ""
        ut = {"text": f"{ord_}{riktning}{lage}"}
        if f_tag is not None:
            ut["framat"] = round(f_tag, 2)
            ut["text"] = vagledning(ord_, riktning, f_tag, sida, spar_text(perr.ref))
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


BESTAMD = {"Hiss": "hissen", "Rulltrappa": "rulltrappan", "Trappa": "trappan"}


def vagledning(ord_, riktning, f, sida, spar):
    """Text i tågets färdriktning. sida = 'fran' (man har klivit av tåget) eller 'till' (tåget man ska med)."""
    obj = f"{BESTAMD[ord_]}{riktning}"
    if sida == "fran":
        if f >= 0.8:
            return f"Gå i tågets färdriktning och ta {obj} i främre änden av perrongen"
        if f >= 0.6:
            return f"Gå en bit i tågets färdriktning och ta {obj}"
        if f > 0.4:
            return f"Ta {obj} mitt på perrongen"
        if f > 0.2:
            return f"Gå en bit bakåt, mot tågets slut, och ta {obj}"
        return f"Gå bakåt, mot tågets slut, och ta {obj} i bakre änden av perrongen"
    if 0.4 < f < 0.6:
        return f"Ta {obj} till perrongen{spar} – du kommer ut mitt på perrongen"
    del_ = "främre änden" if f >= 0.8 else "främre delen" if f >= 0.6 else "bakre delen" if f > 0.2 else "bakre änden"
    return f"Ta {obj} till perrongen{spar} – du kommer ut i {del_}, räknat i färdriktningen för tåget du ska med"


def avkoda_polyline(s):
    pts, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        for k in (0, 1):
            r = sh = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                r |= (b & 31) << sh
                sh += 5
                if b < 32:
                    break
            d = ~(r >> 1) if r & 1 else r >> 1
            if k == 0:
                lat += d
            else:
                lon += d
        pts.append((lat / 1e5, lon / 1e5))
    return pts


def tagriktning(leg, vid_slutet):
    """Tågets riktning (meter, öst/nord) vid slutet eller början av ett transitben, ur benets geometri."""
    if not leg or not leg.get("transitLeg"):
        return None
    pts = avkoda_polyline((leg.get("legGeometry") or {}).get("points") or "")
    if len(pts) < 2:
        return None
    if vid_slutet:
        b = pts[-1]
        a = next((q for q in reversed(pts[:-1]) if avstand(q, b) >= 40), pts[0])
    else:
        a = pts[0]
        b = next((q for q in pts[1:] if avstand(a, q) >= 40), pts[-1])
    v = till_meter(b, a)
    return v if math.hypot(*v) > 5 else None


TAGSLAG = ("SUBWAY", "RAIL", "TRAM", "MONORAIL")


def utgang_fran_perrong(perr, geometri):
    """Sista punkten på perrongen innan gångvägen lämnar den (där man går av perrongen)."""
    sist = None
    for q in geometri:
        d = perr.avstand(q)
        if d <= 10:
            sist = q
        elif d > 25 and sist:
            break
    return sist


def tagtips(index, fore, leg, forsta, hallplats, tag, upp, efter=None):
    """'Åk gärna i främre delen av tåget – …' utifrån var vägen ut från perrongen ligger."""
    namn = (fore.get("to") or {}).get("name") or ""
    if forsta:
        b, s = forsta
        f = b["framat"]
        obj = BESTAMD[{"ElevatorUse": "Hiss", "EscalatorUse": "Rulltrappa", "StairsUse": "Trappa"}[s["feature"]["__typename"]]]
    else:
        # Ingen hiss/rulltrappa/trappa i OTP:s steg: ta punkten där gångvägen lämnar perrongen
        geo = avkoda_polyline((leg.get("legGeometry") or {}).get("points") or "")
        if not geo or not hallplats:
            return None
        perr = index.perrong(geo[0], [hallplats])
        q = utgang_fran_perrong(perr, geo) if perr else None
        f = perr.framat(q, tag) if q else None
        if f is None:
            return None
        spar = (((efter or {}).get("from") or {}).get("stop") or {}).get("platformCode") if (efter or {}).get("transitLeg") else None
        obj = "uppgången" if upp else (f"vägen till spår {spar}" if spar else "vägen vidare")
    mot = f", mot {upp}" if upp else ""
    if obj == "uppgången" and upp:       # inte "uppgången vid X … mot västra uppgången"
        obj, namn, mot = upp, "", ""
    if f >= 0.65:
        return f"Åk gärna i främre delen av tåget – {obj}{' vid ' + namn if namn else ''} ligger i {'främre änden' if f >= 0.8 else 'främre delen'} av perrongen{mot}."
    if f <= 0.35:
        return f"Åk gärna i bakre delen av tåget – {obj}{' vid ' + namn if namn else ''} ligger i {'bakre änden' if f <= 0.2 else 'bakre delen'} av perrongen{mot}."
    return f"Åk gärna i mitten av tåget – {obj}{' vid ' + namn if namn else ''} ligger mitt på perrongen{mot}."


def annotera(svar, index):
    """Lägger till steg['navet'] i ett planConnection-svar. Returnerar antal beskrivna steg."""
    n = 0
    try:
        kanter = svar["data"]["planConnection"]["edges"]
    except (KeyError, TypeError):
        return 0
    for e in kanter or []:
        legs = (e.get("node") or {}).get("legs") or []
        for i, leg in enumerate(legs):
            if leg.get("transitLeg"):
                # Byte utan gångsträcka (t.ex. T-Centralen spår 3 → 4): säg var nästa tåg går
                fore = legs[i - 1] if i > 0 else None
                if fore and fore.get("transitLeg"):
                    a = (((fore.get("to") or {}).get("stop")) or {})
                    b = (((leg.get("from") or {}).get("stop")) or {})
                    ida, idb = a.get("gtfsId", "").split(":")[-1], b.get("gtfsId", "").split(":")[-1]
                    spar = b.get("platformCode")
                    tag = leg.get("mode") in TAGSLAG
                    if ida and ida == idb:
                        text = "Byt tåg vid samma spår" if tag else (f"Byt vid samma läge ({spar})" if spar else "Byt vid samma hållplats")
                    elif not tag:
                        text = f"Byt till läge {spar}" if spar else None
                    elif spar and index.samma_perrong(ida, idb):
                        text = f"Byt till spår {spar} på andra sidan perrongen"
                    elif spar:
                        text = f"Byt till spår {spar}"
                    else:
                        text = None
                    if text:
                        leg.setdefault("navet", {})["byte"] = text
                        n += 1
                continue
            hallplatser = [((leg.get(k) or {}).get("stop") or {}).get("gtfsId", "").split(":")[-1] for k in ("from", "to")]
            fore = legs[i - 1] if i > 0 else None
            efter = legs[i + 1] if i + 1 < len(legs) else None
            tag_fran, tag_till = tagriktning(fore, True), tagriktning(efter, False)
            forsta = None
            vert = [s for s in leg.get("steps") or [] if (s.get("feature") or {}).get("__typename") in ("ElevatorUse", "EscalatorUse", "StairsUse")]
            for k, s in enumerate(vert):
                # Bara nivåbytet närmast perrongen beskrivs i förhållande till perrongen och tåget; övriga (biljetthall,
                # gatuplan) beskrivs för sig, annars blir det "i främre änden av perrongen" om en trappa ute på gatan.
                kant_fran = k == 0 and hallplatser[0]
                kant_till = k == len(vert) - 1 and hallplatser[1]
                if kant_fran or kant_till:
                    b = index.beskriv(s, [h for h in hallplatser if h], hallplatser[0] if kant_fran else None,
                                      hallplatser[1] if kant_till else None, tag_fran, tag_till)
                else:
                    b = index.beskriv(s, [], None, None, None, None, utan_perrong=True)
                if b:
                    s["navet"] = b
                    n += 1
                    if forsta is None and b.get("framat") is not None and b["text"].startswith(("Gå", "Ta")) and "räknat i" not in b["text"]:
                        forsta = (b, s)
            # Uppgång vid start och mål: vilken man går in eller ut genom
            fran_hpl, till_hpl = (leg.get("from") or {}).get("stop"), (leg.get("to") or {}).get("stop")
            upp = None
            granne = fore if fran_hpl else efter      # tåget man kliver av eller på
            if bool(fran_hpl) != bool(till_hpl) and (granne or {}).get("mode") in TAGSLAG:
                upp = index.uppgang_for(avkoda_polyline((leg.get("legGeometry") or {}).get("points") or ""))
                if upp:
                    leg.setdefault("navet", {})["uppgang"] = f"Gå ut via {upp}" if fran_hpl else f"Gå in via {upp}"
                    n += 1
            # Tips på tåget före: åk i den del av tåget som stannar närmast vägen ut (gäller alla resor, inte bara stegfria)
            if fore and fore.get("transitLeg") and fore.get("mode") in TAGSLAG:
                tips = tagtips(index, fore, leg, forsta, hallplatser[0], tag_fran, upp if not till_hpl else None, efter)
                if tips:
                    fore.setdefault("navet", {})["tips"] = tips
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
