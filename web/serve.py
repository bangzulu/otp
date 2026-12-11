#!/usr/bin/env python3
"""Serverar resesöket (web/) och skickar /otp/… vidare till OpenTripPlanner, så att
sidan och OTP får samma ursprung (ingen CORS). Bara standardbiblioteket.

    python3 web/serve.py            # http://localhost:8000, OTP på http://localhost:8080
    OTP_URL=http://nas:8080 WEB_PORT=8000 PLACES_URL=https://platsuppslag.fly.dev python3 web/serve.py
"""
import http.server
import json
import os
import urllib.error
import urllib.request
from functools import partial

ROOT = os.path.dirname(os.path.abspath(__file__))
OTP_URL = os.environ.get("OTP_URL", "http://localhost:8080").rstrip("/")
PLACES_URL = os.environ.get("PLACES_URL", "https://platsuppslag.fly.dev").rstrip("/")
PORT = int(os.environ.get("WEB_PORT", "8000"))
CARTO_KEY = os.environ.get("CARTO_KEY", "")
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
