"""Serwer testów interfejsu: serwuje katalog repozytorium i przyjmuje wynik (POST /__result).

Użycie: python serve.py <katalog_główny> <plik_wyniku> <plik_portu>
Wynik zapisuje do <plik_wyniku> i kończy pracę.
"""

import http.server
import socketserver
import sys
import threading

root, result_path, port_path = sys.argv[1], sys.argv[2], sys.argv[3]


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=root, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass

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
