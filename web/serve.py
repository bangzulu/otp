#!/usr/bin/env python3
"""Serverar resesöket (web/) och skickar /otp/… vidare till OpenTripPlanner, så att
sidan och OTP får samma ursprung (ingen CORS). Bara standardbiblioteket.

    python3 web/serve.py            # http://localhost:8000, OTP på http://localhost:8080
    OTP_URL=http://nas:8080 WEB_PORT=8000 PLACES_URL=https://platsuppslag.fly.dev python3 web/serve.py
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
import urllib.request
from functools import partial

ROOT = os.path.dirname(os.path.abspath(__file__))
OTP_URL = os.environ.get("OTP_URL", "http://localhost:8080").rstrip("/")
PLACES_URL = os.environ.get("PLACES_URL", "https://platsuppslag.fly.dev").rstrip("/")
PORT = int(os.environ.get("WEB_PORT", "8000"))
CARTO_KEY = os.environ.get("CARTO_KEY", "")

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


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path.split("?")[0] == "/config.json":
            with open(os.path.join(ROOT, "config.json"), encoding="utf-8") as f:
                cfg = json.load(f)
            cfg.update({"otp": "", "places": PLACES_URL, "cartoKey": CARTO_KEY})
            body = json.dumps(cfg, ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path.split("?")[0] == "/api/status":
            body = json.dumps(graph_status()).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path.split("?")[0] == "/api/deviations":
            data = deviations()
            body = json.dumps({"ok": data is not None, "messages": data or []}, ensure_ascii=False).encode()
            self.send_response(200 if data is not None else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path.startswith("/otp/"):
            self.proxy()
        else:
            super().do_GET()

    def do_POST(self):
        if self.path.startswith("/otp/"):
            self.proxy()
        else:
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
        self.send_response(status)
        self.send_header("Content-Type", headers.get("Content-Type", "application/json"))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        if not self.path.startswith(("/otp/", "/config.json")) or "50" in str(args[1:2]):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    srv = http.server.ThreadingHTTPServer((HOST, PORT), partial(Handler, directory=ROOT))
    print(f"Resesök: http://localhost:{PORT}  (OTP: {OTP_URL}, platsuppslag: {PLACES_URL})")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
