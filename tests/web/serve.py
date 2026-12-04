"""Serwer testów interfejsu: serwuje katalog repozytorium i przyjmuje wynik (POST /__result).

Użycie: python serve.py <katalog_główny> <plik_wyniku> <plik_portu>
Wynik zapisuje do <plik_wyniku> i kończy pracę.
"""

import http.server
import os
import socketserver
import sys
import threading

root, result_path, port_path = sys.argv[1], sys.argv[2], sys.argv[3]


class _Slice:
    """Plik ograniczony do `n` bajtów – dla copyfile() przy odpowiedzi 206."""

    def __init__(self, f, n):
        self.f, self.n = f, n

    def read(self, size=-1):
        if self.n <= 0:
            return b""
        size = self.n if size < 0 else min(size, self.n)
        data = self.f.read(size)
        self.n -= len(data)
        return data

    def close(self):
        self.f.close()


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=root, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass

    def send_head(self):
        """Obsługa nagłówka Range (206) – bez niej <video> nie da się przewijać."""
        rng = self.headers.get("Range", "")
        path = self.translate_path(self.path)
        if not rng.startswith("bytes=") or not os.path.isfile(path):
            return super().send_head()
        size = os.path.getsize(path)
        a, _, b = rng[6:].split(",")[0].strip().partition("-")
        try:
            if a:
                start, end = int(a), int(b) if b else size - 1
            else:
                start, end = max(0, size - int(b)), size - 1
        except ValueError:
            return super().send_head()
        end = min(end, size - 1)
        if start > end:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return None
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        return _Slice(f, end - start + 1)

    def do_POST(self):
        if self.path != "/__result":
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        with open(result_path, "wb") as f:
            f.write(body)
        self.send_response(204)
        self.end_headers()
        threading.Thread(target=self.server.shutdown, daemon=True).start()


with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Handler) as srv:
    with open(port_path, "w") as f:
        f.write(str(srv.server_address[1]))
    srv.serve_forever()
