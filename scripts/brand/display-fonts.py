#!/usr/bin/env python3
"""
Display fonts for the "programme" look (docs/design.md §Looks): two static Archivo instances, Latin-1
plus typographic punctuation, built from the same source as the wordmark (scripts/brand/build.py).

- archivo-condensed-900.woff2: width 62, weight 900 (big titles and numbers).
- archivo-expanded-800.woff2: width 125, weight 800 (small caps section labels).

    pip install fonttools brotli
    python3 scripts/brand/display-fonts.py
"""
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'apps/web'
SRC = WEB / 'node_modules/@fontsource-variable/archivo/files/archivo-latin-standard-normal.woff2'
OUT = WEB / 'static/fonts'
TEXT = (
    ''.join(chr(c) for c in range(0x20, 0x7F))
    + ''.join(chr(c) for c in range(0xA0, 0x100))
    + '·‘’“”–—…×€'
)

for name, loc in (
    ('archivo-condensed-900.woff2', {'wght': 900, 'wdth': 62}),
    ('archivo-expanded-800.woff2', {'wght': 800, 'wdth': 125}),
):
    font = instantiateVariableFont(TTFont(SRC), loc)
    opts = Options()
    opts.flavor = 'woff2'
    opts.layout_features = ['kern', 'tnum', 'lnum']
    opts.name_IDs = ['*']
    sub = Subsetter(opts)
    sub.populate(text=TEXT)
    sub.subset(font)
    font.flavor = 'woff2'
    font.save(OUT / name)
    print(name, (OUT / name).stat().st_size, 'bytes')
