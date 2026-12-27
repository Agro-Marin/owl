#!/usr/bin/env python3

import os
import posixpath
import sys
from pathlib import Path
from urllib.parse import unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from local_server import REPO_ROOT, NoCacheHandler, serve  # noqa: E402

PLAYGROUND = REPO_ROOT / "tools/playground"
OWL_FILES = {
    "/owl.js": "packages/owl/dist/owl.es.js",
    "/owl.d.ts": "packages/owl/dist/types/owl.d.ts",
}


class PlaygroundHandler(NoCacheHandler):
    def do_GET(self):
        if urlparse(self.path).path == "/playground":
            self.send_response(301)
            self.send_header("Location", "/playground/")
            self.end_headers()
            return
        super().do_GET()

    def translate_path(self, path):
        path = posixpath.normpath(unquote(urlparse(path).path))
        served = path.removeprefix("/playground")
        if served in OWL_FILES:
            return str(REPO_ROOT / OWL_FILES[served])
        if path == "/playground":
            return str(PLAYGROUND / "static/index.html")
        if not path.startswith("/playground/"):
            return str(PLAYGROUND / "static/not-served")
        if served.startswith(("/libs/", "/samples/")):
            return f"{PLAYGROUND}{served}"
        static = f"{PLAYGROUND}/static{served}"
        return static if os.path.exists(static) else f"{PLAYGROUND}/dist{served}"


if __name__ == "__main__":
    serve(PlaygroundHandler, REPO_ROOT, "/playground/")
