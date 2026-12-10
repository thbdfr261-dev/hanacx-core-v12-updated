#!/usr/bin/env python3
"""Fetch the two local browser runtime dependencies used by app/src/main/assets/index.html.

The APK is intentionally offline at runtime. Gradle runs this script before preBuild
when either vendored runtime file is missing. Fonts are not fetched here: the current
Android shell uses the platform/system font fallback rather than a remote stylesheet.
"""
import os
import sys
import urllib.request

OUT = os.path.join(
    os.path.dirname(os.path.abspath(__file__)),
    "..", "app", "src", "main", "assets", "vendor",
)
UA = (
    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36"
)
FILES = {
    "tailwind-3.4.17.js": "https://cdn.tailwindcss.com/3.4.17",
    "lucide-0.454.0.min.js": "https://unpkg.com/lucide@0.454.0/dist/umd/lucide.min.js",
}


def get(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    for name, url in FILES.items():
        path = os.path.join(OUT, name)
        if os.path.exists(path) and os.path.getsize(path) > 1000:
            print("present", name)
            continue
        data = get(url)
        if len(data) < 1000 or data.lstrip()[:1] == b"<":
            sys.exit("bad download for " + url)
        with open(path, "wb") as output:
            output.write(data)
        print("ok", name, len(data))


if __name__ == "__main__":
    main()
