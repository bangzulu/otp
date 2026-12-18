"""Gamla adressen sl-resesok.fly.dev: skickar alla anrop vidare till resesok.fly.dev (301, samma sökväg och sökning)."""
import http.server
import os

VIDARE = os.environ.get("VIDARE", "https://resesok.fly.dev").rstrip("/")


class Handler(http.server.BaseHTTPRequestHandler):
    def flytta(self):
        if self.path == "/healthz":
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")
            return
        # POST (GraphQL) behåller metod och innehåll med 308
        self.send_response(301 if self.command in ("GET", "HEAD") else 308)
        self.send_header("Location", VIDARE + self.path)
        self.send_header("Content-Length", "0")
        self.end_headers()

    do_GET = do_HEAD = do_POST = flytta

    def log_message(self, fmt, *args):
        pass


http.server.ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
