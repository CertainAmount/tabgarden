# Page checklist items 4 and 5 on a built site (bets/webtools/improve/2026-11-29-page-checklist.md):
#   4  7-gram overlap between pages, the method of improve/data/2026-11-29-overlap-baseline/overlap.py (functions
#      lines, words, grams, key and the common-UI rule copied unchanged), over tool and guide pages:
#      limit A: containment (shared / the smaller page's 7-grams) of the text without common UI lines and <aside> <= 10%
#      limit B: the same over the whole <main> <= 20%
#   5  heading order similarity, the method of improve/data/2026-11-29-structure/extract.py + analyze.py (h2/h3 in
#      <main>, normalised: lower case, no punctuation, digits -> N, tool names -> TOOL; similarity 1 - edit distance /
#      longer length) between pages of the same type (tool x tool, guide x guide): <= 0.35 (docs/FLOW.md)
#      The tool names are the baseline's list plus every current tool name (the baseline had 7 tools).
#   Korean tool pages (/ko/<id>/, 2026-12-03) are their own type, 'tool-ko': 4 and 5 compare them as the other pages
#   (words are runs of Unicode letters and digits in Python, so Korean text counts; their common UI lines are found
#   among the Korean tool pages; headings are compared Korean x Korean, with the Korean tool names as TOOL too).
# Usage: python3 -I tests/page-checklist.py <dist> <tools.json>   (tools.json: [{"id":…, "name":…, "name_ko":…}, …])
# Prints one JSON object: pages, limits, every pair over a limit, the largest pair of each measure.
import re, html, itertools, collections, json, sys, os
from html.parser import HTMLParser

DIST, TOOLS_JSON = sys.argv[1], sys.argv[2]
TOOLS = json.load(open(TOOLS_JSON, encoding='utf-8'))
IDS = {t['id'] for t in TOOLS}
LIMIT_A, LIMIT_B, LIMIT_H = 0.10, 0.20, 0.35

# ---- overlap.py (unchanged) ----
SK = r'<(script|style|noscript|template)\b.*?</\1>'
BL = r'</?(p|li|ul|ol|div|section|article|h[1-6]|tr|td|th|table|details|summary|br|nav|aside|button|label|figure|figcaption|dl|dt|dd|select|option|pre|blockquote)\b[^>]*>'
def lines(t, drop_aside=False):
    m = re.search(r'<main[^>]*>(.*)</main>', t, re.S).group(1)
    m = re.sub(SK, '', m, flags=re.S)
    if drop_aside: m = re.sub(r'<aside\b.*?</aside>', '', m, flags=re.S)
    x = html.unescape(re.sub(r'<[^>]+>', ' ', re.sub(BL, '\n', m)))
    return [' '.join(l.split()) for l in x.split('\n') if l.strip()]
def words(ls): return re.findall(r"[\w][\w'’\-]*", ' '.join(ls).lower())
def grams(w): return set(tuple(w[i:i+7]) for i in range(len(w)-6))
DT = re.compile(r'(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, \d{4}')
def key(l): return DT.sub('<DATE>', l)

# ---- extract.py (parser and norm unchanged; the tool name list extended, see above) ----
SKIP = {'script', 'style', 'noscript', 'template'}
class P(HTMLParser):
    def __init__(s):
        super().__init__(convert_charrefs=True); s.inmain = False; s.skip = 0; s.head = []; s.cur = None; s.hbuf = ''; s.h1 = []; s.words = 0
    def handle_starttag(s, t, a):
        if t == 'main': s.inmain = True; return
        if not s.inmain: return
        if t in SKIP: s.skip += 1; return
        if s.skip: return
        if t in ('h1', 'h2', 'h3'): s.cur = t; s.hbuf = ''
    def handle_endtag(s, t):
        if t == 'main': s.inmain = False; return
        if not s.inmain: return
        if t in SKIP: s.skip = max(0, s.skip-1); return
        if s.skip: return
        if t in ('h1', 'h2', 'h3') and s.cur == t:
            txt = ' '.join(s.hbuf.split())
            if t == 'h1': s.h1.append(txt)
            else: s.head.append((t, txt))
            s.cur = None
    def handle_data(s, d):
        if not s.inmain or s.skip: return
        if s.cur: s.hbuf += d
        s.words += len(re.findall(r"\w+", d))
BASE_NAMES = ['images to pdf', 'pdf to images', 'merge pdf', 'split pdf', 'organize pdf', 'compress image', 'resize image', 'compress pdf', 'rotate pdf pages', 'ocr pdf', 'pdf24']
NAMES = BASE_NAMES + sorted({re.sub(r'\s+', ' ', re.sub(r'[^\w\s]', ' ', n.lower())).strip() for t in TOOLS for n in [t['name']] + ([t['name_ko']] if t.get('name_ko') else [])} - set(BASE_NAMES), key=len, reverse=True)
def norm(h):
    x = h.lower()
    x = re.sub(r'[^\w\s]', ' ', x)
    x = re.sub(r'\d+', 'N', x)
    for t in NAMES: x = re.sub(r'\b'+re.escape(t)+r'\b', 'TOOL', x)
    return ' '.join(x.split())
def lev(a, b):
    p = list(range(len(b)+1))
    for i, x in enumerate(a, 1):
        c = [i]
        for j, y in enumerate(b, 1): c.append(min(p[j]+1, c[-1]+1, p[j-1]+(x != y)))
        p = c
    return p[-1]
def sim(a, b):
    if not a and not b: return None
    return 1-lev(a, b)/max(len(a), len(b))

# ---- pages: every page of the build (assets/manifest.json "pages"; sitemap.xml leaves out the ones kept out of search), typed by path ----
paths = list(json.load(open(os.path.join(DIST, 'assets', 'manifest.json'), encoding='utf-8'))['pages'])
def typ(p):
    m = re.fullmatch(r'/en/([a-z0-9-]+)/', p)
    if m and m.group(1) in IDS: return 'tool'
    if re.fullmatch(r'/en/guides/[^/]+/', p): return 'guide'
    m = re.fullmatch(r'/ko/([a-z0-9-]+)/', p)
    if m and m.group(1) in IDS: return 'tool-ko'
    return 'other'
T = {p: typ(p) for p in paths}
SRC = {p: open(os.path.join(DIST, p.strip('/'), 'index.html') if p != '/' else os.path.join(DIST, 'index.html'), encoding='utf-8').read() for p in paths}
L = {p: lines(SRC[p]) for p in paths}
LA = {p: lines(SRC[p], True) for p in paths}
common = {}
for ty in ('tool', 'guide', 'other', 'tool-ko'):
    us = [p for p in paths if T[p] == ty]; c = collections.Counter(l for p in us for l in set(key(x) for x in L[p]))
    thr = 0.8*len(us); common[ty] = [l for l, n in c.items() if n >= thr]
LIA = {p: [l for l in LA[p] if key(l) not in set(common[T[p]])] for p in paths}
G = {'full': {p: grams(words(L[p])) for p in paths}, 'noui_aside': {p: grams(words(LIA[p])) for p in paths}}
cmp = [p for p in paths if T[p] in ('tool', 'guide', 'tool-ko')]
over, top = {'A': [], 'B': [], 'H': []}, {}
def note(k, v, a, b, lim):
    if v is None: return
    if k not in top or v > top[k][0]: top[k] = [round(v, 4), a, b]
    if v > lim: over[k].append([a, b, round(v, 4)])
for a, b in itertools.combinations(cmp, 2):
    for k, gk, lim in (('A', 'noui_aside', LIMIT_A), ('B', 'full', LIMIT_B)):
        A, B = G[gk][a], G[gk][b]; m = min(len(A), len(B))
        note(k, len(A & B)/m if m else None, a, b, lim)
pages = {}
for p in paths:
    pp = P(); pp.feed(SRC[p])
    pages[p] = dict(type=T[p], words=pp.words, h1=pp.h1, headings=[norm(x) for _, x in pp.head])
for a, b in itertools.combinations(cmp, 2):
    if T[a] == T[b]: note('H', sim(pages[a]['headings'], pages[b]['headings']), a, b, LIMIT_H)
print(json.dumps(dict(limits=dict(A=LIMIT_A, B=LIMIT_B, H=LIMIT_H), compared=len(cmp), pairs=len(cmp)*(len(cmp)-1)//2,
  common={k: len(v) for k, v in common.items()}, top=top, over=over,
  pages={p: dict(type=v['type'], words=v['words'], h1=v['h1'], headings=len(v['headings'])) for p, v in pages.items()}), ensure_ascii=False))
