#!/usr/bin/env python3
"""Serverar resesöket (web/) och skickar /otp/… vidare till OpenTripPlanner, så att
sidan och OTP får samma ursprung (ingen CORS). Bara standardbiblioteket (aviseringar i tjanster.py
kräver dessutom cryptography).

    python3 web/serve.py            # http://localhost:8000, OTP på http://localhost:8080
    OTP_URL=http://nas:8080 WEB_PORT=8000 PLACES_URL=https://navet-api.fly.dev python3 web/serve.py
"""
import gzip
import http.server
import json
import os
import re
import threading
import time
from datetime import datetime
import urllib.error
import urllib.parse
import urllib.request
from functools import partial

from byte import Laddare, annotera
import tjanster

ROOT = os.path.dirname(os.path.realpath(__file__))
OTP_URL = os.environ.get("OTP_URL", "http://localhost:8080").rstrip("/")
PLACES_URL = os.environ.get("PLACES_URL", "https://navet-api.fly.dev").rstrip("/")
PORT = int(os.environ.get("WEB_PORT", "8000"))
CARTO_KEY = os.environ.get("CARTO_KEY", "").strip().strip('"\'')
if CARTO_KEY.startswith("CARTO_KEY="):      # hela .env-raden inklistrad som secret
    CARTO_KEY = CARTO_KEY[len("CARTO_KEY="):].strip().strip('"\'')

# --- Störningar från SL Deviations (samma källa som sl.se/trafiklaget), samma regler som i tabellen ---
DEVIATIONS_URL = os.environ.get("DEVIATIONS_URL", "https://deviations.integration.sl.se/v1/messages?future=false")
DEV_MIN_INTERVAL = 60          # Trafiklab ber om högst ett anrop per minut
ACCESS_RE = re.compile(r"\b(hiss\w*|rulltrapp\w*|entré\w*|uppgång\w*|utgång\w*|ramp\w*)\b", re.I)
# Information som inte är en störning för resan: skyltar, utrop, trygghet, halka
INFO_RE = re.compile(r"\b(skylt\w*|högtalar\w*|utrop\w*|informationssystem\w*|display\w*|trygghet\w*|otrygg\w*|"
                     r"halka|hala plattformar|halt på)\b", re.I)
_dev = {"data": None, "at": 0.0, "tried": 0.0}
_dev_lock = threading.Lock()


def _epoch(s):
    try:
        return int(datetime.fromisoformat(s).timestamp()) if s else None
    except ValueError:
        return None


def _compact(raw):
    """Deviations → lista med det resesöket behöver, klassad som traffic/access/info."""
    out, now = [], time.time()
    for d in raw:
        pub = d.get("publish") or {}
        since, until = _epoch(pub.get("from")), _epoch(pub.get("upto"))
        if (since and since > now) or (until and until < now):
            continue
        mvs = d.get("message_variants") or [{}]
        mv = next((m for m in mvs if m.get("language") == "sv"), mvs[0])
        header = (mv.get("header") or "").strip()
        details = re.sub(r"\n{3,}", "\n\n", (mv.get("details") or "").replace("\r", "")).strip()
        if not header and not details:
            continue
        if details.lower().startswith(header.lower()) and re.match(r"\s*([.:!\n]|$)", details[len(header):]):
            details = details[len(header):].lstrip(" .:!\n")
        scope = d.get("scope") or {}
        prio = d.get("priority") or {}
        facility = any((c or {}).get("group") == "FACILITY" for c in d.get("categories") or [])
        imp = prio.get("importance_level") or 0
        if facility or ACCESS_RE.search(header):
            cat = "access"
        elif INFO_RE.search(header) or imp <= 2:
            cat = "info"
        else:
            cat = "traffic"
        out.append({
            "id": str(d.get("deviation_case_id") or ""), "header": header.rstrip("."), "details": details,
            "category": cat, "importance": imp, "urgency": prio.get("urgency_level") or 0,
            "lines": [{"designation": l.get("designation", ""), "mode": l.get("transport_mode", "")} for l in scope.get("lines") or []],
            "stops": [s.get("name") for s in scope.get("stop_areas") or [] if s.get("name")],
            "since": since, "until": until,
        })
    return out


def _fetch_deviations():
    req = urllib.request.Request(DEVIATIONS_URL, headers={"Accept-Encoding": "gzip", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        body = r.read()
        if r.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
    return _compact(json.loads(body))


WORK = os.path.join(os.path.dirname(ROOT), "work")


def graph_status():
    """När grafen byggdes och om datan den bygger på är nyare (bygget har då inte körts eller misslyckats)."""
    mt = lambda f: os.path.getmtime(os.path.join(WORK, f)) if os.path.exists(os.path.join(WORK, f)) else None
    g = mt("graph.obj")
    inputs = {"osm": mt("stockholm.osm.pbf"), "gtfs": mt("sl-gtfs.zip")}
    newer = [k for k, v in inputs.items() if g and v and v > g]
    return {"graph": g, "inputs": inputs, "stale": newer, "local": g is not None}


def deviations():
    """Cachade meddelanden, eller None om källan inte gått att nå."""
    now = time.time()
    with _dev_lock:
        if now - _dev["tried"] >= DEV_MIN_INTERVAL:
            _dev["tried"] = now
            try:
                _dev["data"], _dev["at"] = _fetch_deviations(), now
            except Exception as e:  # noqa: BLE001
                print(f"SL Deviations: {e}")
        if _dev["data"] is None or now - _dev["at"] > 15 * 60:
            return None
        return _dev["data"]
HOST = os.environ.get("HOST", "127.0.0.1")
TEXTTYPER = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
             ".json": "application/json", ".graphql": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
             ".svg": "image/svg+xml"}

# Stationsindex (hissar, rulltrappor, perronger ur OSM) för att beskriva var bytena sker, se byte.py
STATIONER = Laddare(
    os.environ.get("STATIONER", os.path.join(ROOT, "..", "work", "stationer.json")),
    os.environ.get("STATIONER_URL", "https://github.com/bangzulu/otp/releases/download/osm/stationer.json"))

# --- Uppvärmning och avstängning (på Fly) ---
# När någon öppnar resesöket väcks OTP och navet-api direkt, så att de hinner starta medan sidan laddas.
# Medan resesöket används hålls OTP vaken (Flys proxy stänger den annars efter några minuter utan sökningar).
# Efter IDLE_MIN minuter utan anrop avslutar resesöket sig självt; OTP och navet-api stängs sedan av på egen hand.
IDLE_MIN = float(os.environ.get("IDLE_MIN", "0"))
KEEPALIVE_S = 240
_senast = {"anrop": time.time(), "vackt": 0.0}


def _ping(url, timeout=120):
    try:
        urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "resesok-uppvarmning"}), timeout=timeout).read(64)
    except Exception:
        pass


def vack():
    """Väck OTP och navet-api i bakgrunden (högst en gång per minut)."""
    if time.time() - _senast["vackt"] < 60:
        return
    _senast["vackt"] = time.time()
    for url in (OTP_URL + "/", PLACES_URL + "/api/health"):
        threading.Thread(target=_ping, args=(url,), daemon=True).start()


def _vakt():
    while True:
        time.sleep(KEEPALIVE_S)
        idle = time.time() - _senast["anrop"]
        if IDLE_MIN and idle > IDLE_MIN * 60:
            print(f"Inga anrop på {IDLE_MIN:.0f} min, stänger av (Fly startar igen vid nästa besök)", flush=True)
            os._exit(0)
        if idle < max(IDLE_MIN * 60, 600):
            _ping(OTP_URL + "/")


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".webmanifest": "application/manifest+json"}

    # Kartversionen låg tidigare på /karta/ och är nu huvudsidan: gamla länkar (även delade resor) skickas vidare.
    def gammal_karta(self, skicka=True):
        if self.path.split("?")[0] != "/karta" and not self.path.startswith("/karta/"):
            return False
        rest = self.path[6:].lstrip("/")
        if not skicka:                      # API-anrop från en gammal sida: korta bara sökvägen
            self.path = "/" + rest
            return False
        self.send_response(301)
        self.send_header("Location", "/" + rest)
        self.send_header("Content-Length", "0")
        self.end_headers()
        return True

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.gammal_karta():
            return
        if self.path == "/healthz":   # Flys hälsokontroll: räknas inte som aktivitet
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")
            return
        _senast["anrop"] = time.time()
        if self.path.split("?")[0] in ("/", "/index.html", "/config.json"):
            vack()
        sokvag = self.path.split("?")[0]
        if sokvag.endswith((".py", ".pyc")) or "__pycache__" in sokvag:   # serverns egen kod serveras inte
            self.send_error(404)
        elif sokvag == "/config.json":
            with open(os.path.join(ROOT, "config.json"), encoding="utf-8") as f:
                cfg = json.load(f)
            cfg.update({"otp": "", "places": PLACES_URL, "cartoKey": CARTO_KEY})
            self.svara(200, cfg)
        elif sokvag == "/api/status":
            self.svara(200, graph_status())
        elif sokvag == "/api/deviations":
            data = deviations()
            self.svara(200 if data is not None else 503, {"ok": data is not None, "messages": data or []})
        elif self.path.startswith("/otp/"):
            self.proxy()
        elif self.path.startswith("/api/vader"):
            self.svara(*tjanster.vader(urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)))
        elif self.path == "/api/push/nyckel":
            self.svara(200, {"nyckel": tjanster.vapid_public(), "epost": tjanster.epost_finns()})
        elif self.path.startswith("/api/dela/"):
            self.svara(*tjanster.dela_hamta(self.path[10:].split("?")[0]))
        elif not self.statisk(sokvag):
            super().do_GET()

    def skicka(self, status, body, typ="application/json"):
        """Skickar svaret, gzip-komprimerat när klienten klarar det och svaret är stort (OTP-svar, app.js …)."""
        gz = len(body) > 1024 and "gzip" in (self.headers.get("Accept-Encoding") or "")
        if gz:
            body = gzip.compress(body, 6)
        self.send_response(status)
        self.send_header("Content-Type", typ)
        if gz:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def svara(self, status, data):
        self.skicka(status, json.dumps(data, ensure_ascii=False).encode())

    def statisk(self, sokvag):
        """Textfiler (html, js, css, json …) komprimeras; övrigt (bilder) sköts av SimpleHTTPRequestHandler."""
        typ = TEXTTYPER.get(os.path.splitext(sokvag)[1] or ".html")
        fil = os.path.realpath(os.path.join(ROOT, urllib.parse.unquote(sokvag).lstrip("/") or "index.html"))
        if os.path.isdir(fil):
            fil = os.path.join(fil, "index.html")
        if not typ or not fil.startswith(ROOT + os.sep) or not os.path.isfile(fil):
            return False
        with open(fil, "rb") as f:
            self.skicka(200, f.read(), typ)
        return True

    def json_in(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 300_000:
            return None
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return None

    def api(self):
        """POST/PUT/DELETE mot /api/push och /api/dela. Returnerar False om sökvägen inte är en sådan."""
        p = self.path.split("?")[0]
        rutter = {("POST", "/api/push/bevaka"): tjanster.bevaka, ("POST", "/api/push/sluta"): tjanster.avbevaka,
                  ("POST", "/api/push/testa"): tjanster.testa, ("POST", "/api/dela"): tjanster.dela_skapa}
        f = rutter.get((self.command, p))
        if not f and not (self.command in ("PUT", "POST") and p.startswith("/api/dela/")):
            return False
        body = self.json_in()
        if body is None:
            self.svara(400, {"fel": "ogiltig JSON"})
        elif f:
            self.svara(*f(body))
        else:
            self.svara(*tjanster.dela_uppdatera(p[10:], body))
        return True

    def do_PUT(self):
        self.gammal_karta(skicka=False)
        _senast["anrop"] = time.time()
        if not self.api():
            self.send_error(405)

    def do_POST(self):
        self.gammal_karta(skicka=False)
        _senast["anrop"] = time.time()
        if self.path.startswith("/otp/"):
            self.proxy()
        elif not self.api():
            self.send_error(405)

    def proxy(self):
        length = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(length) if length else None
        req = urllib.request.Request(OTP_URL + self.path, data=data, method=self.command)
        for h in ("Content-Type", "Accept", "Accept-Language"):
            if self.headers.get(h):
                req.add_header(h, self.headers[h])
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                status, headers, body = r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            status, headers, body = e.code, e.headers, e.read()
        except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
            msg = json.dumps({"errors": [{"message": f"OTP nås inte på {OTP_URL} ({e})"}]}).encode()
            status, headers, body = 502, {"Content-Type": "application/json"}, msg
        if status == 200 and self.command == "POST" and b"planConnection" in body[:200]:
            try:
                index = STATIONER.hamta()
                if index:
                    svar = json.loads(body)
                    if annotera(svar, index):
                        body = json.dumps(svar, ensure_ascii=False).encode()
            except Exception as e:  # noqa: BLE001 – beskrivningarna är ett tillägg, resan ska alltid fram
                print(f"Kunde inte beskriva bytena: {e}", flush=True)
        self.skicka(status, body, headers.get("Content-Type", "application/json"))

    def log_message(self, fmt, *args):
        if not self.path.startswith(("/otp/", "/config.json", "/healthz")) or "50" in str(args[1:2]):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    srv = http.server.ThreadingHTTPServer((HOST, PORT), partial(Handler, directory=ROOT))
    threading.Thread(target=_vakt, daemon=True).start()
    # Stationsindexet laddas direkt i bakgrunden, så att första sökningen efter en kallstart inte väntar på nedladdningen
    threading.Thread(target=STATIONER.hamta, daemon=True).start()
    tjanster.starta(OTP_URL, lambda: _senast.update(anrop=time.time()))
    print(f"Resesök: http://localhost:{PORT}  (OTP: {OTP_URL}, platsuppslag: {PLACES_URL})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
