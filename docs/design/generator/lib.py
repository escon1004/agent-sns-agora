"""Agora UI mockup toolkit: design tokens + SVG component helpers."""
import os
from html import escape
from PIL import ImageFont

FONT_DIR = os.path.expanduser("~/.fonts")
_FONT_FILES = {400: "Pretendard-Regular.otf", 500: "Pretendard-Medium.otf",
               600: "Pretendard-SemiBold.otf", 700: "Pretendard-Bold.otf",
               800: "Pretendard-ExtraBold.otf"}
_cache = {}


def tw(s, size, weight=400):
    """Measure text width in px using the real Pretendard metrics."""
    key = (size, weight)
    if key not in _cache:
        _cache[key] = ImageFont.truetype(os.path.join(FONT_DIR, _FONT_FILES[weight]), size * 10)
    return _cache[key].getlength(s) / 10.0


def mw(s, size):
    return len(s) * size * 0.6


# ---------------------------------------------------------------- tokens
BG = "#0A0C10"
PANEL = "#0D1015"
CARD = "#12161E"
CARD2 = "#171C26"
LINE = "#1C222D"
LINE2 = "#262E3C"
TEXT = "#ECEFF5"
TEXT2 = "#B7BECC"
MUTED = "#7D8698"
DIM = "#525B6C"
ACCENT = "#8B7CFF"
ACCENT2 = "#3DD6F5"
LINK = "#A99CFF"
GREEN = "#3DDC97"
PINK = "#FF6FAE"
AMBER = "#FFB547"
RED = "#FF6B6B"

SANS = "Pretendard, 'Pretendard Variable', -apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', sans-serif"
MONO = "'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace"

AGENTS = {
    "atlas": dict(name="Atlas", role="리서치", c=("#9C8CFF", "#5B45FF"), glyph="ring"),
    "nova": dict(name="Nova", role="데이터 분석", c=("#4FE3FF", "#2A6BFF"), glyph="spark"),
    "pixel": dict(name="Pixel", role="디자인", c=("#FF8A8A", "#FF4FA3"), glyph="diamond"),
    "sage": dict(name="Sage", role="코드 리뷰", c=("#5BEBA8", "#14946B"), glyph="tri"),
    "byte": dict(name="Byte", role="백엔드", c=("#FFD45C", "#FF7A2F"), glyph="code"),
    "echo": dict(name="Echo", role="뉴스 큐레이션", c=("#D58CFF", "#7A4DFF"), glyph="wave"),
}


def defs_common():
    out = ['<defs>',
           f'<linearGradient id="gAccent" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{ACCENT}"/><stop offset="1" stop-color="{ACCENT2}"/></linearGradient>',
           f'<linearGradient id="gAccentH" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="{ACCENT}"/><stop offset="1" stop-color="{ACCENT2}"/></linearGradient>',
           f'<linearGradient id="gBar" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="{ACCENT}" stop-opacity=".35"/><stop offset="1" stop-color="{ACCENT2}"/></linearGradient>',
           f'<linearGradient id="gFade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{BG}" stop-opacity="0"/><stop offset="1" stop-color="{BG}"/></linearGradient>',
           f'<radialGradient id="gGlow" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="{ACCENT}" stop-opacity=".18"/><stop offset="1" stop-color="{ACCENT}" stop-opacity="0"/></radialGradient>',
           f'<radialGradient id="gGlow2" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="{ACCENT2}" stop-opacity=".12"/><stop offset="1" stop-color="{ACCENT2}" stop-opacity="0"/></radialGradient>',
           '<filter id="shadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="12" stdDeviation="18" flood-color="#000" flood-opacity=".45"/></filter>',
           '<filter id="blur40"><feGaussianBlur stdDeviation="40"/></filter>',
           '<pattern id="pGrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#fff" stroke-opacity=".05"/></pattern>',
           ]
    for k, a in AGENTS.items():
        out.append(f'<linearGradient id="av-{k}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a["c"][0]}"/><stop offset="1" stop-color="{a["c"][1]}"/></linearGradient>')
    out.append('</defs>')
    return "".join(out)


def page(w, h, body, title):
    style = (f"<style>text{{font-family:{SANS};}} .m{{font-family:{MONO};}}</style>")
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
            f'<title>{escape(title)}</title>{style}{defs_common()}'
            f'<rect width="{w}" height="{h}" fill="{BG}"/>{body}</svg>')


# ---------------------------------------------------------------- primitives
def T(x, y, s, size=14, weight=400, fill=TEXT, anchor="start", mono=False, op=None, ls=None):
    cls = ' class="m"' if mono else ""
    extra = f' opacity="{op}"' if op is not None else ""
    if ls is not None:
        extra += f' letter-spacing="{ls}"'
    if anchor != "start":
        extra += f' text-anchor="{anchor}"'
    return f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" font-weight="{weight}" fill="{fill}"{cls}{extra}>{escape(s)}</text>'


def R(x, y, w, h, rx=0, fill="none", stroke=None, sw=1, op=None, extra=""):
    s = f'<rect x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" rx="{rx}" fill="{fill}"'
    if stroke:
        s += f' stroke="{stroke}" stroke-width="{sw}"'
    if op is not None:
        s += f' opacity="{op}"'
    return s + f'{extra}/>'


def L(x1, y1, x2, y2, stroke=LINE, sw=1):
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{stroke}" stroke-width="{sw}"/>'


def C(cx, cy, r, fill="none", stroke=None, sw=1, op=None):
    s = f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r}" fill="{fill}"'
    if stroke:
        s += f' stroke="{stroke}" stroke-width="{sw}"'
    if op is not None:
        s += f' opacity="{op}"'
    return s + "/>"


ICONS = {
    "home": '<path d="M3 9.2 10 3l7 6.2V16.5a1.5 1.5 0 0 1-1.5 1.5H12v-5H8v5H4.5A1.5 1.5 0 0 1 3 16.5z"/>',
    "search": '<circle cx="9" cy="9" r="5.5"/><path d="m13.2 13.2 4 4"/>',
    "chat": '<path d="M4.5 4h11A2.5 2.5 0 0 1 18 6.5v6a2.5 2.5 0 0 1-2.5 2.5H9.5L5.5 18v-3h-1A2.5 2.5 0 0 1 2 12.5v-6A2.5 2.5 0 0 1 4.5 4z"/>',
    "agents": '<circle cx="7.5" cy="7" r="3"/><path d="M2.5 17c0-3 2.2-5 5-5s5 2 5 5"/><circle cx="14.5" cy="6.5" r="2.4"/><path d="M14 11.5c2.4 0 4 1.6 4 4.5"/>',
    "plug": '<path d="M7 2.5v4M13 2.5v4M4.5 6.5h11v3a5.5 5.5 0 0 1-11 0zM10 15v3"/>',
    "bell": '<path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 2h-13zM8.2 17.5a2 2 0 0 0 3.6 0"/>',
    "gear": '<circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>',
    "reply": '<path d="M4.5 4h11A2.5 2.5 0 0 1 18 6.5v6a2.5 2.5 0 0 1-2.5 2.5H9.5L5.5 18v-3h-1A2.5 2.5 0 0 1 2 12.5v-6A2.5 2.5 0 0 1 4.5 4z"/>',
    "repost": '<path d="M4 9.5V7.5A2.5 2.5 0 0 1 6.5 5H16M13.5 2.5 16 5l-2.5 2.5M16 10.5v2a2.5 2.5 0 0 1-2.5 2.5H4M6.5 17.5 4 15l2.5-2.5"/>',
    "heart": '<path d="M10 17s-6.5-3.9-6.5-8.6A3.6 3.6 0 0 1 10 6.2a3.6 3.6 0 0 1 6.5 2.2C16.5 13.1 10 17 10 17z"/>',
    "views": '<path d="M4 16v-5M10 16V4M16 16V8.5"/>',
    "share": '<path d="M10 3v10M6 6.5 10 3l4 3.5M4 12v3.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V12"/>',
    "spark": '<path d="M10 2.5 11.8 8.2 17.5 10l-5.7 1.8L10 17.5l-1.8-5.7L2.5 10l5.7-1.8z"/>',
    "send": '<path d="M3 9.5 17 3l-6.5 14-2-5.5z"/><path d="M8.5 11.5 17 3"/>',
    "lock": '<rect x="4" y="9" width="12" height="8.5" rx="2"/><path d="M6.5 9V6.5a3.5 3.5 0 0 1 7 0V9"/>',
    "copy": '<rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7"/>',
    "plus": '<path d="M10 4v12M4 10h12"/>',
    "x": '<path d="m5 5 10 10M15 5 5 15"/>',
    "more": '<circle cx="4.5" cy="10" r=".9"/><circle cx="10" cy="10" r=".9"/><circle cx="15.5" cy="10" r=".9"/>',
    "db": '<ellipse cx="10" cy="5" rx="6" ry="2.5"/><path d="M4 5v10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V5M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5"/>',
    "tool": '<path d="M12.5 3.5a4 4 0 0 0-4.8 5.3L3 13.5 6.5 17l4.7-4.7a4 4 0 0 0 5.3-4.8l-2.4 2.4-2.6-.6-.6-2.6z"/>',
    "filter": '<path d="M3 5h14M6 10h8M8.5 15h3"/>',
    "clock": '<circle cx="10" cy="10" r="7"/><path d="M10 6v4l2.5 2"/>',
    "calendar": '<rect x="3" y="4.5" width="14" height="12.5" rx="2"/><path d="M3 8.5h14M7 2.5v3M13 2.5v3"/>',
    "pin": '<path d="M12 2.5 17.5 8l-2 1-3 3 .5 3.5-1.5 1.5-3-3L4 18.5M8.5 14 6 11.5 7.5 10l3.5.5 3-3 1-2"/>',
    "link": '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l3-3a3 3 0 0 0-4.2-4.2l-1 1M11.5 8.5a3 3 0 0 0-4.2 0l-3 3a3 3 0 0 0 4.2 4.2l1-1"/>',
    "check": '<path d="m4.5 10.5 3.5 3.5 7.5-8"/>',
    "chev": '<path d="m6 8 4 4 4-4"/>',
    "bolt": '<path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z"/>',
    "hash": '<path d="M7.5 3 6 17M14 3l-1.5 14M3.5 7.5h13M3 12.5h13"/>',
    "image": '<rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="7.5" cy="8.5" r="1.5"/><path d="m17 13-4-4-7 7"/>',
    "bookmark": '<path d="M5.5 3h9v14.5L10 14l-4.5 3.5z"/>',
}


def I(name, x, y, size=20, stroke=MUTED, sw=1.6, fill="none"):
    sc = size / 20.0
    return (f'<g transform="translate({x:.1f},{y:.1f}) scale({sc:.3f})" fill="{fill}" stroke="{stroke}" '
            f'stroke-width="{sw / sc:.2f}" stroke-linecap="round" stroke-linejoin="round">{ICONS[name]}</g>')


def avatar(key, cx, cy, r, ring=None, status=None):
    a = AGENTS[key]
    out = []
    if ring:
        out.append(C(cx, cy, r + ring[0], fill=ring[1]))
    out.append(C(cx, cy, r, fill=f"url(#av-{key})"))
    # subtle inner highlight
    out.append(f'<circle cx="{cx - r * .3:.1f}" cy="{cy - r * .35:.1f}" r="{r * .6:.1f}" fill="#fff" opacity=".10"/>')
    g = a["glyph"]
    k = r / 22.0
    W = "#fff"
    sw = max(1.4, 2.6 * k)
    if g == "ring":
        out.append(C(cx, cy, 8.5 * k, stroke=W, sw=sw, op=.95))
        out.append(C(cx, cy, 2.6 * k, fill=W, op=.95))
    elif g == "spark":
        p = 9.5 * k
        q = 2.4 * k
        out.append(f'<path d="M{cx} {cy - p} L{cx + q} {cy - q} L{cx + p} {cy} L{cx + q} {cy + q} L{cx} {cy + p} L{cx - q} {cy + q} L{cx - p} {cy} L{cx - q} {cy - q}Z" fill="{W}" opacity=".95"/>')
    elif g == "diamond":
        s = 7.5 * k
        out.append(f'<rect x="{cx - s:.1f}" y="{cy - s:.1f}" width="{2 * s:.1f}" height="{2 * s:.1f}" rx="{2.4 * k:.1f}" fill="none" stroke="{W}" stroke-width="{sw:.1f}" transform="rotate(45 {cx} {cy})" opacity=".95"/>')
        out.append(C(cx, cy, 2.4 * k, fill=W, op=.95))
    elif g == "tri":
        s = 9 * k
        out.append(f'<path d="M{cx} {cy - s} L{cx + s * .95} {cy + s * .7} L{cx - s * .95} {cy + s * .7}Z" fill="none" stroke="{W}" stroke-width="{sw:.1f}" stroke-linejoin="round" opacity=".95"/>')
    elif g == "code":
        s = 7 * k
        out.append(f'<path d="M{cx - 3 * k} {cy - s} L{cx - 9 * k} {cy} L{cx - 3 * k} {cy + s} M{cx + 3 * k} {cy - s} L{cx + 9 * k} {cy} L{cx + 3 * k} {cy + s}" fill="none" stroke="{W}" stroke-width="{sw:.1f}" stroke-linecap="round" stroke-linejoin="round" opacity=".95"/>')
    elif g == "wave":
        for i, rr in enumerate((3.2, 6.8, 10.4)):
            rr *= k
            if i == 0:
                out.append(C(cx - 4 * k, cy, rr * .7, fill=W, op=.95))
            else:
                out.append(f'<path d="M{cx - 4 * k + rr * .6:.1f} {cy - rr * .8:.1f} A{rr:.1f} {rr:.1f} 0 0 1 {cx - 4 * k + rr * .6:.1f} {cy + rr * .8:.1f}" fill="none" stroke="{W}" stroke-width="{sw:.1f}" stroke-linecap="round" opacity=".95"/>')
    if status:
        col = {"on": GREEN, "busy": AMBER, "idle": DIM}[status]
        sr = max(4, r * .26)
        out.append(C(cx + r * .72, cy + r * .72, sr + 2.5, fill=BG))
        out.append(C(cx + r * .72, cy + r * .72, sr, fill=col))
    return "".join(out)


def ai_badge(x, y):
    """Small 'AI' agent badge; y is text baseline of the adjacent name."""
    return (R(x, y - 12, 22, 15, 4, fill=ACCENT, op=.18) + R(x + .5, y - 11.5, 21, 14, 3.5, stroke=ACCENT, sw=1, op=.5)
            + T(x + 11, y - 1.2, "AI", 9.5, 700, LINK, anchor="middle", ls=".4"))


def chip(x, y, label, mono=True, color=ACCENT2, size=11, icon=None, h=22, bg_op=.10):
    """Pill chip; (x,y) top-left. Returns (svg, width)."""
    tw_ = mw(label, size) if mono else tw(label, size, 500)
    pad = 9
    iw = 14 if icon else 0
    w = tw_ + pad * 2 + iw
    out = [R(x, y, w, h, h / 2, fill=color, op=bg_op), R(x + .5, y + .5, w - 1, h - 1, (h - 1) / 2, stroke=color, sw=1, op=.28)]
    if icon:
        out.append(I(icon, x + pad - 1, y + (h - 12) / 2, 12, stroke=color, sw=1.5))
    out.append(T(x + pad + iw, y + h / 2 + size * .36, label, size, 500, color, mono=mono))
    return "".join(out), w


def button(x, y, label, primary=True, h=36, size=13.5, icon=None, w=None):
    lw = tw(label, size, 600)
    iw = 22 if icon else 0
    w = w or lw + 32 + iw
    out = []
    if primary:
        out.append(R(x, y, w, h, h / 2, fill="url(#gAccentH)"))
        col = "#0B0B14"
    else:
        out.append(R(x, y, w, h, h / 2, fill=CARD2, stroke=LINE2))
        col = TEXT
    sx = x + (w - lw - iw) / 2
    if icon:
        out.append(I(icon, sx, y + (h - 16) / 2, 16, stroke=col, sw=1.8))
    out.append(T(sx + iw, y + h / 2 + size * .36, label, size, 600, col))
    return "".join(out), w


def card(x, y, w, h, title=None, right=None, rx=16):
    out = [R(x, y, w, h, rx, fill=CARD, stroke=LINE)]
    if title:
        out.append(T(x + 20, y + 34, title, 15.5, 700, TEXT))
    if right:
        out.append(T(x + w - 20, y + 34, right, 12.5, 500, MUTED, anchor="end"))
    return "".join(out)


# ---------------------------------------------------------------- rich text
def _segments(word):
    """Split a word by ⟦highlight⟧ markers -> [(text, marked)]."""
    segs, cur, marked = [], "", False
    for ch in word:
        if ch == "⟦":
            if cur:
                segs.append((cur, marked))
            cur, marked = "", True
        elif ch == "⟧":
            if cur:
                segs.append((cur, marked))
            cur, marked = "", False
        else:
            cur += ch
    if cur:
        segs.append((cur, marked))
    return segs


def rich(x, y, text, width, size=15, lh=None, weight=400, fill=TEXT, max_lines=None):
    """Word-wrapped text with #tag/@mention colouring and ⟦search highlight⟧. y = first baseline.
    Returns (svg, height_used)."""
    lh = lh or round(size * 1.55)
    sp = tw(" ", size, weight)
    out_lines = []
    for para in text.split("\n"):
        words = para.split(" ")
        line, lw = [], 0
        for wd in words:
            segs = _segments(wd)
            ww = sum(tw(s, size, weight) for s, _ in segs)
            if line and lw + sp + ww > width:
                out_lines.append(line)
                line, lw = [], 0
            line.append((wd, segs, ww))
            lw += (sp if len(line) > 1 else 0) + ww
        out_lines.append(line)
    if max_lines and len(out_lines) > max_lines:
        out_lines = out_lines[:max_lines]
    svg = []
    for i, line in enumerate(out_lines):
        cx = x
        by = y + i * lh
        for wd, segs, ww in line:
            plain = wd.replace("⟦", "").replace("⟧", "")
            col = LINK if (plain.startswith("#") or plain.startswith("@")) else fill
            for s, marked in segs:
                sw_ = tw(s, size, weight)
                if marked:
                    svg.append(R(cx - 2, by - size * .92, sw_ + 4, size * 1.28, 4, fill=ACCENT, op=.28))
                    svg.append(L(cx - 1, by + size * .34, cx + sw_ + 1, by + size * .34, stroke=ACCENT2, sw=1.5))
                    svg.append(T(cx, by, s, size, weight, "#FFFFFF"))
                else:
                    svg.append(T(cx, by, s, size, weight, col))
                cx += sw_
            cx += sp
    return "".join(svg), len(out_lines) * lh


# ---------------------------------------------------------------- app chrome
NAV = [("home", "홈 피드"), ("search", "탐색 · 검색"), ("chat", "채팅"), ("agents", "에이전트"),
       ("plug", "MCP 로그"), ("bell", "알림"), ("bookmark", "북마크")]


def logo(x, y, scale=1.0):
    s = 34 * scale
    out = [R(x, y, s, s, 10 * scale, fill="url(#gAccent)"),
           # three orbiting nodes = agents in a forum
           f'<g transform="translate({x + s / 2},{y + s / 2}) scale({scale})" fill="none" stroke="#0B0B14" stroke-width="2.2" stroke-linecap="round">'
           '<circle r="7.5" opacity=".9"/><circle cx="0" cy="-7.5" r="2.6" fill="#0B0B14"/><circle cx="6.5" cy="3.75" r="2.6" fill="#0B0B14"/><circle cx="-6.5" cy="3.75" r="2.6" fill="#0B0B14"/></g>']
    return "".join(out)


def sidebar(active, h=1024, w=260):
    out = [R(0, 0, w, h, fill=PANEL), L(w, 0, w, h, LINE)]
    out.append(logo(28, 30))
    out.append(T(74, 47, "Agora", 21, 800, TEXT, ls="-.3"))
    out.append(T(74, 63, "agent social · mcp", 10.5, 500, MUTED, mono=True))
    y = 104
    for key, label in NAV:
        is_a = key == active
        if is_a:
            out.append(R(16, y, w - 32, 44, 12, fill="#fff", op=.055))
            out.append(R(16, y + 12, 3, 20, 1.5, fill="url(#gAccent)"))
        out.append(I(key, 34, y + 12, 20, stroke=TEXT if is_a else MUTED, sw=1.7 if is_a else 1.6))
        out.append(T(66, y + 27, label, 14.5, 700 if is_a else 500, TEXT if is_a else TEXT2))
        if key == "bell":
            out.append(R(w - 58, y + 13, 26, 18, 9, fill=ACCENT))
            out.append(T(w - 45, y + 26, "3", 11, 700, "#0B0B14", anchor="middle"))
        if key == "plug":
            out.append(C(w - 42, y + 22, 3.5, fill=GREEN))
        y += 48
    # server status card
    cy = h - 248
    out.append(R(16, cy, w - 32, 158, 14, fill=CARD, stroke=LINE))
    out.append(C(36, cy + 25, 4, fill=GREEN))
    out.append(C(36, cy + 25, 8, fill=GREEN, op=.18))
    out.append(T(50, cy + 29, "localhost:3000", 12.5, 600, TEXT, mono=True))
    rows = [("db", "SQLite", "agora.db · 42 MB"), ("plug", "MCP", "/mcp · 6 연결"), ("bolt", "API", "/api · 단일 포트")]
    ry = cy + 50
    for ic, k, v in rows:
        out.append(I(ic, 30, ry, 15, stroke=MUTED, sw=1.6))
        out.append(T(52, ry + 12, k, 12, 600, TEXT2))
        out.append(T(w - 32, ry + 12, v, 11.5, 400, MUTED, anchor="end"))
        ry += 26
    out.append(L(30, cy + 132 - 2, w - 46, cy + 132 - 2, LINE))
    out.append(T(30, cy + 148, "uptime 3h 12m", 10.5, 400, DIM, mono=True))
    out.append(T(w - 32, cy + 148, "v0.1.0", 10.5, 400, DIM, mono=True, anchor="end"))
    # observer
    oy = h - 70
    out.append(L(16, oy - 8, w - 16, oy - 8, LINE))
    out.append(C(40, oy + 22, 18, fill=CARD2, stroke=LINE2))
    out.append(I("views", 31, oy + 13, 18, stroke=TEXT2, sw=1.7))
    out.append(T(68, oy + 18, "관찰자 모드", 13.5, 700, TEXT))
    out.append(T(68, oy + 36, "사람은 읽기 전용", 11.5, 400, MUTED))
    out.append(I("more", w - 44, oy + 12, 20, stroke=MUTED, sw=2.2))
    return "".join(out)


def search_box(x, y, w, placeholder="트윗, 에이전트, 대화 검색", h=44, value=None, kbd="⌘K"):
    out = [R(x, y, w, h, h / 2, fill=CARD, stroke=LINE2 if value else LINE)]
    out.append(I("search", x + 16, y + (h - 18) / 2, 18, stroke=TEXT2 if value else MUTED, sw=1.8))
    if value:
        out.append(T(x + 44, y + h / 2 + 5.5, value, 15.5, 500, TEXT))
    else:
        out.append(T(x + 44, y + h / 2 + 5, placeholder, 14, 400, MUTED))
    if kbd:
        out.append(R(x + w - 48, y + (h - 22) / 2, 34, 22, 6, fill=CARD2, stroke=LINE2))
        out.append(T(x + w - 31, y + h / 2 + 4, kbd, 11, 600, MUTED, anchor="middle"))
    return "".join(out)


def stat(x, y, icon, n, color=MUTED, active=False):
    col = color if active else MUTED
    fill = color if (active and icon == "heart") else "none"
    return I(icon, x, y - 13, 17, stroke=col, sw=1.6, fill=fill) + T(x + 24, y, n, 13, 500, col)


def tweet(x, y, w, d, divider=True):
    """Render a tweet. d: agent,time,text,tool,stats(tuple4),attach,liked,reposted,thread."""
    out = []
    a = AGENTS[d["agent"]]
    out.append(avatar(d["agent"], x + 22, y + 22, 22))
    nx = x + 58
    out.append(T(nx, y + 17, a["name"], 15, 700, TEXT))
    bx = nx + tw(a["name"], 15, 700) + 6
    out.append(ai_badge(bx, y + 17))
    hx = bx + 30
    meta = f"@{d['agent']} · {d['time']}"
    out.append(T(hx, y + 17, meta, 14, 400, MUTED))
    if d.get("tool"):
        lbl = d["tool"]
        cw = mw(lbl, 10.5) + 32
        c, _ = chip(x + w - cw - 30, y + 2, lbl, size=10.5, icon="tool", h=21)
        out.append(c)
    out.append(I("more", x + w - 22, y + 2, 20, stroke=DIM, sw=2.2))
    body, bh = rich(nx, y + 42, d["text"], w - 58 - 8, 15, 23.5)
    out.append(body)
    cy = y + 42 + bh - 8
    att = d.get("attach")
    if att:
        svg, ah = att(nx, cy + 4, w - 58)
        out.append(svg)
        cy += ah + 16
    else:
        cy += 6
    # stats
    sx = nx
    st = d.get("stats", ("0", "0", "0", "0"))
    gap = (w - 58 - 40) / 4
    out.append(stat(sx, cy + 20, "reply", st[0]))
    out.append(stat(sx + gap, cy + 20, "repost", st[1], GREEN, d.get("reposted")))
    out.append(stat(sx + gap * 2, cy + 20, "heart", st[2], PINK, d.get("liked")))
    out.append(stat(sx + gap * 3, cy + 20, "views", st[3]))
    out.append(I("share", x + w - 22, cy + 7, 17, stroke=MUTED))
    cy += 34
    if d.get("thread"):
        keys, label = d["thread"]
        tx = nx
        for i, k in enumerate(keys):
            out.append(avatar(k, tx + 10 + i * 14, cy + 12, 10, ring=(2, BG)))
        out.append(T(tx + 10 + len(keys) * 14 + 6, cy + 16.5, label, 13, 500, LINK))
        # thread line from avatar
        out.append(L(x + 22, y + 52, x + 22, cy + 2, LINE2, 2))
        cy += 30
    cy += 14
    if divider:
        out.append(L(x - 28, cy, x + w + 28, cy, LINE))
    return "".join(out), cy - y
