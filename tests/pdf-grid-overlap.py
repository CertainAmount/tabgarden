"""Split Long PDF Page, Cut into a grid with an overlap: the boxes each piece should have, worked out here from the
source page as Poppler reads it (pdfinfo -box), and compared with the boxes Poppler reads on the pieces. Nothing is
shared with src/long-page.js: the cells are made in the page as shown (u to the right, v down from the shown top left
corner), widened on the sides that meet a neighbour by half the overlap, and turned back into the page's own units.

Input on stdin, JSON: [{ "name", "src", "page" (1-based), "out", "first" (1-based), "cols", "rows",
                         "overlap" (points as shown), "uu" (UserUnit, 1 if none) }]
Output: one line per case; exit 1 if a box differs by more than 0.006 (pdfinfo prints two decimals).
Run by tests/pdf-grid.mjs: python3 -I tests/pdf-grid-overlap.py < cases.json
"""
import json, re, subprocess, sys


def boxes(path, first, last):
    text = subprocess.run(['pdfinfo', '-box', '-f', str(first), '-l', str(last), path], capture_output=True, text=True, check=True).stdout
    out = {}
    for m in re.finditer(r'^Page\s+(\d+)\s+(MediaBox|CropBox):\s+([-\d.\s]+)$', text, re.M):
        out.setdefault(int(m.group(1)), {})[m.group(2)] = [float(v) for v in m.group(3).split()]
    for m in re.finditer(r'^Page\s+(\d+)\s+rot:\s+(-?\d+)', text, re.M):
        out.setdefault(int(m.group(1)), {})['rot'] = int(m.group(2)) % 360
    return out


def expected(src, cols, rows, overlap, uu):
    media, crop, rot = src['MediaBox'], src['CropBox'], src['rot']
    x0, y0, x1, y1 = max(media[0], crop[0]), max(media[1], crop[1]), min(media[2], crop[2]), min(media[3], crop[3])
    W, H = x1 - x0, y1 - y0
    SW, SH = (H, W) if rot in (90, 270) else (W, H)  # the shown width and height, in the page's units
    o = overlap / uu / 2  # half the overlap, in the page's units

    def to_page(u, v):
        if rot == 90:
            return x0 + v, y0 + u
        if rot == 180:
            return x1 - u, y0 + v
        if rot == 270:
            return x1 - v, y1 - u
        return x0 + u, y1 - v

    cells = []
    for r in range(rows):
        for c in range(cols):
            u0 = c * SW / cols - (o if c > 0 else 0)
            u1 = (c + 1) * SW / cols + (o if c < cols - 1 else 0)
            v0 = r * SH / rows - (o if r > 0 else 0)
            v1 = (r + 1) * SH / rows + (o if r < rows - 1 else 0)
            pts = [to_page(u, v) for u in (u0, u1) for v in (v0, v1)]
            cells.append([min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts)])
    return cells, rot


bad = 0
for case in json.load(sys.stdin):
    src = boxes(case['src'], case['page'], case['page'])[case['page']]
    want, rot = expected(src, case['cols'], case['rows'], case['overlap'], case.get('uu', 1))
    n = len(want)
    got = boxes(case['out'], case['first'], case['first'] + n - 1)
    off = []
    for k, cell in enumerate(want):
        g = got.get(case['first'] + k, {})
        for key in ('MediaBox', 'CropBox'):
            if key not in g or any(abs(a - b) > 0.006 for a, b in zip(cell, g[key])):
                off.append(f'piece {k + 1} {key} {g.get(key)} != {[round(v, 3) for v in cell]}')
        if g.get('rot') != rot:
            off.append(f'piece {k + 1} rot {g.get("rot")} != {rot}')
    bad += bool(off)
    print(('FAIL ' if off else 'ok ') + f"{case['name']}: {n} pieces" + ('; ' + '; '.join(off[:4]) if off else ''))
sys.exit(1 if bad else 0)
