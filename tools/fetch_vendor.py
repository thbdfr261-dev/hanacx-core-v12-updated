#!/usr/bin/env python3
"""Downloads the web dependencies of assets/index.html into app/src/main/assets/vendor/ so the app works offline from the first launch.
   Needs network once (Gradle runs this before the build; `python3 tools/fetch_vendor.py` by hand). Stdlib only. Re-runs skip files that exist."""
import hashlib, os, re, sys, urllib.request

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'app', 'src', 'main', 'assets', 'vendor')
UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36'   # modern UA -> Google serves woff2
FILES = {   # same versions index.html used from the CDNs
    'tailwind-3.4.17.js': 'https://cdn.tailwindcss.com/3.4.17',
    'lucide-0.454.0.min.js': 'https://unpkg.com/lucide@0.454.0/dist/umd/lucide.min.js',
}
FONTS = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600;700&family=IBM+Plex+Sans+Thai:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600;700&display=swap'

def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=60) as r:
        return r.read()

def main():
    os.makedirs(os.path.join(OUT, 'fonts'), exist_ok=True)
    for name, url in FILES.items():
        p = os.path.join(OUT, name)
        if os.path.exists(p) and os.path.getsize(p) > 1000: continue
        data = get(url)
        if len(data) < 1000 or data.lstrip()[:1] == b'<': sys.exit('bad download for ' + url)
        open(p, 'wb').write(data); print('ok', name, len(data))
    css_path = os.path.join(OUT, 'fonts.css')
    if not (os.path.exists(css_path) and os.path.getsize(css_path) > 1000):
        css = get(FONTS).decode('utf-8')
        def grab(m):
            url = m.group(1); fn = hashlib.sha1(url.encode()).hexdigest()[:16] + '.woff2'
            fp = os.path.join(OUT, 'fonts', fn)
            if not os.path.exists(fp): open(fp, 'wb').write(get(url))
            return 'url(fonts/' + fn + ')'
        css = re.sub(r'url\((https://fonts\.gstatic\.com/[^)]+)\)', grab, css)
        if 'fonts.gstatic.com' in css: sys.exit('font rewrite incomplete')
        open(css_path, 'w', encoding='utf-8').write(css); print('ok fonts.css')

if __name__ == '__main__':
    main()
