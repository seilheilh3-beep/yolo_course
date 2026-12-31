"""Loopback HTTP interface shared by the device session and the local demo."""

import json
import re
import secrets
import socket
import sqlite3
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from canteen import history_file
from monitor import report

ROOT = Path(__file__).resolve().parent
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
STATIC = {
    "monitor.css": "text/css",
    "live.css": "text/css",
    "insights.css": "text/css",
    "insights.js": "text/javascript",
    "display.js": "text/javascript",
    "relay.js": "text/javascript",
    "icons.js": "text/javascript",
    "illustrations/mark.svg": "image/svg+xml",
}
for collection in ("items", "thumbs"):
    for index in range(20):
        STATIC[f"illustrations/{collection}/{index}.webp"] = "image/webp"
STATIC["illustrations/items/empty.webp"] = "image/webp"


class Server(ThreadingHTTPServer):
    def __init__(self, session, port):
        super().__init__(("127.0.0.1", port), UI)
        self.host = f"127.0.0.1:{self.server_port}"
        self.key = secrets.token_hex(16)
        self.session = session
        self.timeout = 0.3


class UI(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, kind, data=b"", code=200):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "connect-src 'self'; img-src 'self'; media-src 'self' blob:; frame-ancestors 'none'",
        )
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except OSError:
            pass

    def send_json(self, data, code=200):
        self.send(
            "application/json; charset=utf-8",
            json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
            code,
        )

    def authorized(self):
        return (
            self.headers.get("Host") == self.server.host
            and self.headers.get("X-Taurus") == self.server.key
        )

    def do_POST(self):
        if not self.authorized():
            return self.send_error(403)
        view = self.server.session
        # Consume short JSON bodies even for the original /mode and /stop routes.
        # Unread data can make Windows reset the connection before the reply arrives.
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            return self.send_error(400)
        if not 0 <= length <= 1024:
            return self.send_error(400)
        body = self.rfile.read(length)
        if self.path == "/stop":
            view.stop.set()
            if view.link and (not view.metrics.last or time.monotonic() - view.metrics.last > 2):
                try:
                    view.link.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            return self.send("text/plain", b"ok")
        if view.stop.is_set():
            return self.send_error(409)
        try:
            if self.path in ("/mode/hand", "/mode/trash"):
                view.desk.control("mode", self.path.rsplit("/", 1)[1])
                return self.send("text/plain", b"ok")
            if self.path != "/action":
                return self.send_error(404)
            payload = json.loads(body)
            if not isinstance(payload, dict) or not isinstance(payload.get("action"), str):
                raise ValueError("Invalid action")
            value = payload.get("value")
            if type(value) not in (int, str, type(None)):
                raise ValueError("Invalid input")
            if not view.desk.demo and payload["action"] in ("item", "gesture"):
                return self.send_error(403)
            with view.desk.lock:
                changed = view.desk.control(payload["action"], value)
                snapshot = view.desk.snapshot()
            self.send_json({"changed": changed, "data": snapshot})
        except (ValueError, TypeError, RecursionError):
            self.send_json({"error": "请求无效"}, 400)
        except sqlite3.Error:
            self.send_json({"error": "本机记录写入失败"}, 503)

    def do_GET(self):
        if self.headers.get("Host") != self.server.host:
            return self.send_error(403)
        url = urlsplit(self.path)
        if url.path == "/":
            page = (ROOT / "index.html").read_bytes()
            return self.send(
                "text/html; charset=utf-8", page.replace(b"__KEY__", self.server.key.encode())
            )
        name = url.path.removeprefix("/")
        if name in STATIC:
            return self.send(STATIC[name], (ROOT / name).read_bytes())
        if url.path == "/favicon.ico":
            return self.send("text/plain", code=204)
        if not self.authorized():
            return self.send_error(403)

        view = self.server.session
        params = {k: v[0] for k, v in parse_qs(url.query).items()}
        if url.path == "/status":
            return self.send_json(view.snapshot())
        if url.path == "/telemetry":
            return self.send_json(view.telemetry())
        if url.path == "/workbench":
            payload = view.desk.snapshot(params.get("since"))
            if payload is None:
                return self.send("text/plain", code=204)
            return self.send_json(payload)
        if url.path in ("/report", "/history.csv", "/history.xlsx"):
            try:
                if url.path == "/report":
                    return self.send(XLSX, report(view.snapshot()))
                excel = url.path.endswith(".xlsx")
                data = history_file(view.desk.records(), params, excel)
                return self.send(XLSX if excel else "text/csv; charset=utf-8", data)
            except ImportError:
                return self.send_error(503)
            except (ValueError, OverflowError):
                return self.send_error(400)
        if url.path != "/frame":
            return self.send_error(404)
        view.last_seen = time.monotonic()
        value = params.get("seen", "0")
        seen = int(value) if re.fullmatch(r"[0-9]{1,9}", value) else 0
        if 0 < seen <= view.frame:
            view.painted(seen, params)
        deadline = time.monotonic() + 0.35
        while not view.stop.is_set() and time.monotonic() < deadline:
            data = view.latest
            if data and data[0] > seen and time.monotonic() - data[2] < 1.5:
                return self.send("application/octet-stream", data[1])
            time.sleep(0.012)
        self.send("text/plain", code=204)
