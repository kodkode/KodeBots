"""WCAG contrast of every text colour on every surface it sits on. 4.5:1 is the mark for small text."""
def lum(h):
    h = h.lstrip("#"); r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    f = lambda c: c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
def ratio(a, b):
    la, lb = sorted((lum(a), lum(b)), reverse=True); return (la + 0.05) / (lb + 0.05)
def table(name, texts, surfaces, floor=4.5):
    bad = 0
    print(f"\n{name}")
    for tn, tc in texts.items():
        cells = []
        for sn, sc in surfaces.items():
            r = ratio(tc, sc); mark = " " if r >= floor else "✗"; bad += r < floor
            cells.append(f"{sn} {r:4.1f}{mark}")
        print(f"  {tn:14s} {tc}  " + "  ".join(cells))
    return bad
import sys
sets = {
 "before": {
  "Mac dark":   ({"text": "#ececec", "muted": "#8b8b8b", "faint": "#5e5e5e"}, {"chat": "#141414", "sidebar": "#1d1d1d", "surface": "#242424", "bubble": "#262626", "your bubble": "#3c3c3c"}),
  "Mac light":  ({"text": "#111111", "muted": "#777777", "faint": "#a8a8a8"}, {"chat": "#ffffff", "sidebar": "#f5f5f5", "surface": "#f3f3f3", "bubble": "#f2f2f2"}),
  "Phone light": ({"text": "#0f0f0f", "muted": "#8a8a8a", "faint": "#b8b8b8"}, {"page": "#ffffff", "group": "#f4f4f4", "sheet": "#f1f1f1", "field": "#e4e4e4", "bubble": "#f2f2f2"}),
  "Phone dark":  ({"text": "#ececec", "muted": "#8e8e8e", "faint": "#5e5e5e"}, {"page": "#171717", "group": "#232323", "sheet": "#1d1d1d", "field": "#2c2c2c", "bubble": "#2a2a2a", "your bubble": "#3d3d3d"}),
 },
 "after": {
  "Mac dark":   ({"text": "#f2f2f2", "muted": "#b4b4b4", "faint": "#969696"}, {"chat": "#141414", "sidebar": "#1d1d1d", "surface": "#242424", "bubble": "#262626", "your bubble": "#3c3c3c"}),
  "Mac light":  ({"text": "#111111", "muted": "#595959", "faint": "#6b6b6b"}, {"chat": "#ffffff", "sidebar": "#f5f5f5", "surface": "#f1f1f1", "bubble": "#f0f0f0"}),
  "Phone light": ({"text": "#0f0f0f", "muted": "#5c5c5c", "faint": "#6e6e6e"}, {"page": "#ffffff", "group": "#f4f4f4", "sheet": "#f1f1f1", "field": "#e4e4e4", "bubble": "#f2f2f2"}),
  "Phone dark":  ({"text": "#f0f0f0", "muted": "#b0b0b0", "faint": "#989898"}, {"page": "#171717", "group": "#232323", "sheet": "#1b1b1b", "field": "#2e2e2e", "bubble": "#2a2a2a", "your bubble": "#3d3d3d"}),
 },
}
for which in ("before", "after"):
    print(f"\n===== {which} =====")
    bad = sum(table(n, t, s) for n, (t, s) in sets[which].items())
    print(f"\n{which}: {bad} pairs under 4.5:1")
