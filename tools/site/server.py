#!/usr/bin/env python3

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from local_server import REPO_ROOT, NoCacheHandler, serve  # noqa: E402


class SiteHandler(NoCacheHandler):
    def translate_path(self, path):
        if path == "/owl" or path.startswith("/owl/"):
            path = path.removeprefix("/owl") or "/"
        return super().translate_path(path)


if __name__ == "__main__":
    serve(SiteHandler, REPO_ROOT / "dist" / "website")
