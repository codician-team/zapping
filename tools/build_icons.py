#!/usr/bin/env python3
"""Build the favicon and the app icons from the site's own parts.

The mark is the italic Z of the wordmark (outline in tools/mark-z.json, made
by tools/make_mark.py), on lilac security paper, with the foil security thread
down its left edge. The large app icons add a guilloché rosette drawn with
the same formula as the seals on the site (site/js/guilloche.js), from the
SHA-256 hash of the word "zapping".

Writes site/favicon.svg and the PNGs in site/icons, rendered with an
installed Chromium-based browser.

Usage:
    python3 tools/build_icons.py
"""
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_pdf import BROWSERS  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "site", "icons")
with open(os.path.join(ROOT, "tools", "mark-z.json"), encoding="utf-8") as f:
    Z = json.load(f)["Z"]

PAPER = "#e9e7f2"
PAPER_LIFT = "#f5f4fb"
INK = "#1b1340"
INKS = ["27,19,64", "11,117,102", "86,76,133", "210,29,87", "124,92,255"]
FOIL = """<linearGradient id="foil" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff4d9d"/><stop offset=".22" stop-color="#ffb23e"/>
      <stop offset=".46" stop-color="#1fd3a6"/><stop offset=".7" stop-color="#7c5cff"/>
      <stop offset="1" stop-color="#ff4d9d"/>
    </linearGradient>"""


def bands(seed, count=5):
    """Port of bands() in site/js/guilloche.js."""
    b = seed
    out = []
    for k in range(count):
        o = k * 6
        out.append({
            "n": 3 + b[o] % 17,
            "m": 2 + b[o + 1] % 11,
            "R": 0.2 + (k / (count - 1)) * 0.62 + (b[o + 2] / 255 - 0.5) * 0.05,
            "A": 0.03 + (b[o + 3] / 255) * 0.065,
            "B": 0.006 + (b[o + 4] / 255) * 0.03,
            "phi": (b[o + 5] / 255) * 2 * math.pi,
            "strands": 7 + b[o] % 6,
            "ink": INKS[(b[31 - k] + k) % len(INKS)],
        })
    return out


def rosette(cx, cy, scale, width, alpha, steps=360):
    paths = []
    for band in bands(hashlib.sha256(b"zapping").digest()):
        delta = math.pi / band["strands"]
        for j in range(band["strands"]):
            p1 = band["phi"] + j * delta
            p2 = -2 * j * delta
            pts = []
            for i in range(steps + 1):
                th = i / steps * 2 * math.pi
                r = (band["R"] + band["A"] * math.cos(band["n"] * th + p1) + band["B"] * math.cos(band["m"] * th + p2)) * scale
                pts.append("%.2f %.2f" % (cx + r * math.cos(th), cy + r * math.sin(th)))
            paths.append('<path d="M%s" stroke="rgba(%s,%s)"/>' % ("L".join(pts), band["ink"], alpha))
    return '<g fill="none" stroke-width="%s">%s</g>' % (width, "".join(paths))


def letter(cx, cy, height, fill=INK):
    s = height / Z["height"]
    x = cx - Z["width"] * s / 2
    y = cy - height / 2
    return '<path transform="translate(%.3f %.3f) scale(%.5f)" d="%s" fill="%s"/>' % (x, y, s, Z["d"], fill)


FOIL_D = """<linearGradient id="fd" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ff4d9d"/><stop offset=".3" stop-color="#ffb23e"/>
      <stop offset=".55" stop-color="#1fd3a6"/><stop offset=".8" stop-color="#7c5cff"/>
      <stop offset="1" stop-color="#ff4d9d"/>
    </linearGradient>"""


def foil_ring(cx, cy, R, A, n, strands, width, highlight=True, steps=480):
    """One guilloche ring stroked in foil, with a faint highlight strand."""
    out = []
    delta = math.pi / strands
    for stroke, w, ph in (("url(#fd)", width, 0.0),) + ((("rgba(255,255,255,.18)", width / 4, 0.12),) if highlight else ()):
        for j in range(strands):
            pts = []
            for i in range(steps + 1):
                th = i / steps * 2 * math.pi
                r = R + A * math.cos(n * th + ph + j * delta)
                pts.append("%.2f %.2f" % (cx + r * math.cos(th), cy + r * math.sin(th)))
            out.append('<path d="M%sZ" fill="none" stroke="%s" stroke-width="%s"/>' % ("L".join(pts), stroke, w))
    return "".join(out)


def hologram(size, radius, thread=True, inset=1.0, strands=5, width=None, highlight=True):
    """The hologram: intaglio ink, one iridescent engraved ring, and the
    security thread on the left edge. No letters."""
    s = size / 512
    cx = (276 if thread else 256) * s
    parts = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {z} {z}" width="{z}" height="{z}">'.format(z=size),
        "<defs>%s%s<clipPath id=\"c\"><rect width=\"%s\" height=\"%s\" rx=\"%.1f\"/></clipPath></defs>" % (FOIL, FOIL_D, size, size, radius),
        '<g clip-path="url(#c)">',
        '<rect width="%s" height="%s" fill="%s"/>' % (size, size, INK),
        foil_ring(cx, size / 2, 150 * s * inset, 34 * s * inset, 7, strands, (width or 6) * s, highlight),
    ]
    if thread:
        parts.append('<rect width="%.2f" height="%s" fill="url(#foil)"/>' % (40 * s, size))
    parts.append("</g></svg>")
    return "".join(parts)


def favicon(size=64):
    """Tab size: fewer, heavier strands so the ring survives 16 pixels."""
    return hologram(size, 13 * size / 64, thread=True, strands=3, width=22, highlight=False)


ICONS = [
    # file, pixels, svg, transparent background
    ("icon-192.png", 192, lambda: hologram(192, 42), True),
    ("icon-512.png", 512, lambda: hologram(512, 112), True),
    ("maskable-512.png", 512, lambda: hologram(512, 0, thread=False, inset=0.82), False),
    ("apple-touch-icon.png", 180, lambda: hologram(180, 0), False),
    # Favicons for search results and browser tabs. Google asks for a square
    # icon whose side is a multiple of 48 pixels (or an SVG), crawlable and
    # linked from the home page; /favicon.ico is what older tools ask for.
    ("favicon-48.png", 48, lambda: favicon(48), True),
    ("favicon-96.png", 96, lambda: favicon(96), True),
    ("favicon-192.png", 192, lambda: favicon(192), True),
    ("favicon-16.png", 16, lambda: favicon(16), True),
    ("favicon-32.png", 32, lambda: favicon(32), True),
]
# Only bundled into /favicon.ico, not published on their own.
ICO_ONLY = {"favicon-16.png", "favicon-32.png", "favicon-48.png"}


def build_ico():
    """site/favicon.ico holding the 16, 32 and 48 pixel renders."""
    from PIL import Image
    imgs = [Image.open(os.path.join(OUT, "favicon-%d.png" % n)).convert("RGBA") for n in (48, 32, 16)]
    imgs[0].save(os.path.join(ROOT, "site", "favicon.ico"), format="ICO",
                 sizes=[(48, 48), (32, 32), (16, 16)], append_images=imgs[1:])
    for name in ICO_ONLY:
        os.remove(os.path.join(OUT, name))
    print("wrote site/favicon.ico (16, 32, 48)")


def main():
    with open(os.path.join(ROOT, "site", "favicon.svg"), "w", encoding="utf-8") as f:
        f.write(favicon())
    print("wrote site/favicon.svg")
    browser = next((b for b in BROWSERS if os.path.exists(b)), None)
    if not browser:
        sys.exit("No Chromium-based browser found; edit BROWSERS in build_pdf.py.")
    os.makedirs(OUT, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for name, size, svg, clear in ICONS:
            page = os.path.join(tmp, name + ".html")
            with open(page, "w", encoding="utf-8") as f:
                f.write("<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>" + svg())
            cmd = [
                browser, "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
                "--user-data-dir=" + os.path.join(tmp, "profile"),
                "--force-device-scale-factor=1", "--window-size=%d,%d" % (size, size),
                "--default-background-color=" + ("00000000" if clear else "1b1340ff"),
                "--screenshot=" + os.path.join(OUT, name), "file://" + page,
            ]
            subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
            print("wrote site/icons/" + name)
        build_ico()
        # a 16 and 32 pixel preview of the favicon, for checking only
        prev = os.path.join(tmp, "fav.html")
        with open(prev, "w", encoding="utf-8") as f:
            f.write('<!doctype html><style>body{margin:0;background:#fff;display:flex;gap:6px;padding:6px}</style>'
                    '<img src="file://%s" width="16" height="16"><img src="file://%s" width="32" height="32">'
                    '<img src="file://%s" width="64" height="64"><div style="background:#202124;padding:6px;display:flex;gap:6px">'
                    '<img src="file://%s" width="16" height="16"><img src="file://%s" width="32" height="32"></div>'
                    % ((os.path.join(ROOT, "site", "favicon.svg"),) * 5))
        subprocess.run([browser, "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
                        "--user-data-dir=" + os.path.join(tmp, "profile"), "--force-device-scale-factor=2",
                        "--window-size=200,80", "--allow-file-access-from-files",
                        "--screenshot=" + os.path.join(tmp, "..", "favicon-preview.png"), "file://" + prev],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)


if __name__ == "__main__":
    main()
