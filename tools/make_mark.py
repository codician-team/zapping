#!/usr/bin/env python3
"""Extract the outline of the italic Z from the site's Bodoni Moda font.

The result, tools/mark-z.json, is committed, so building the icons does not
need this script or its dependency. Run it again only to change the letter.

Needs fontTools and brotli (for woff2), for example installed to a folder:
    python3 -m pip install --target /some/dir fonttools brotli
    PYTHONPATH=/some/dir python3 tools/make_mark.py
"""
import json
import os

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT = os.path.join(ROOT, "site", "fonts", "bodoni-italic-latin.woff2")
OUT = os.path.join(ROOT, "tools", "mark-z.json")

# Heavy weight and a small optical size: small optical sizes have sturdier
# hairlines, which survive being drawn 16 pixels tall.
AXES = {"wght": 800, "opsz": 11}


def outline(font, char):
    glyphs = font.getGlyphSet()
    name = font.getBestCmap()[ord(char)]
    bounds = BoundsPen(glyphs)
    glyphs[name].draw(bounds)
    xmin, ymin, xmax, ymax = bounds.bounds
    pen = SVGPathPen(glyphs)
    # flip the y axis and move the box to the origin
    glyphs[name].draw(TransformPen(pen, (1, 0, 0, -1, -xmin, ymax)))
    return {"d": pen.getCommands(), "width": xmax - xmin, "height": ymax - ymin}


def main():
    font = TTFont(FONT)
    font = instantiateVariableFont(font, AXES)
    data = {"source": "Bodoni Moda Italic, SIL Open Font License 1.1", "axes": AXES, "Z": outline(font, "Z")}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1)
    print("wrote tools/mark-z.json", round(data["Z"]["width"]), "x", round(data["Z"]["height"]))


if __name__ == "__main__":
    main()
