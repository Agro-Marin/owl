from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = "127.0.0.1"
PORT = 8000
REPO_ROOT = Path(__file__).resolve().parent.parent


class NoCacheHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()


def serve(handler, directory, path="/"):
    with ThreadingHTTPServer(
        (HOST, PORT), partial(handler, directory=directory)
    ) as httpd:
        print(f"Serving {directory} on http://{HOST}:{PORT}{path}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
