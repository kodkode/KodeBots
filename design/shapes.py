"""Draw the Bot shapes as smooth outlines in a 100x100 box, after the reference: soft, slightly turned,
with two small tilted eyes up and to the right. Writes the same data for the Mac (TS) and the phone (Swift)."""
import numpy as np, json, math
N = 120
T = np.linspace(0, 2 * np.pi, N, endpoint=False)

def smooth(r, k):
    """Round the corners of a polar outline by averaging each radius with its neighbours."""
    if k <= 0: return r
    w = np.hanning(2 * k + 3)[1:-1]; w /= w.sum()
    ext = np.concatenate([r[-k:], r, r[:k]])
    return np.convolve(ext, w, mode="valid")

def polygon(n, turn=0.0, round_=7):
    a = (T - turn) % (2 * np.pi / n) - np.pi / n
    return smooth(np.cos(np.pi / n) / np.cos(a), round_)

def lobes(centres, radius):
    """The outline of several circles joined: a cloud or a flower, with soft creases between the lobes."""
    r = np.zeros(N)
    for i, t in enumerate(T):
        d = np.array([math.cos(t), math.sin(t)]); best = 0
        for (cx, cy), rad in zip(centres, radius):
            b = d[0] * cx + d[1] * cy; c = cx * cx + cy * cy - rad * rad
            disc = b * b - c
            if disc >= 0: best = max(best, b + math.sqrt(disc))
        r[i] = best
    return r

def ring(n, dist, rad, turn=0.0, jitter=None):
    cs, rs = [(0, 0)], [dist * 0.9]
    for i in range(n):
        a = turn + 2 * np.pi * i / n
        j = 1 + (jitter[i % len(jitter)] if jitter else 0)
        cs.append((dist * j * math.cos(a), dist * j * math.sin(a))); rs.append(rad * j)
    return cs, rs

def outline(r, sx=1.0, sy=1.0, turn=0.0, fit=92):
    x = r * np.cos(T) * sx; y = r * np.sin(T) * sy
    c, s = math.cos(turn), math.sin(turn)
    x, y = x * c - y * s, x * s + y * c
    w, h = x.max() - x.min(), y.max() - y.min()
    k = fit / max(w, h)
    x = (x - (x.max() + x.min()) / 2) * k + 50; y = (y - (y.max() + y.min()) / 2) * k + 50
    return np.stack([x, y], 1)

def drop():
    # a teardrop: a round body with straight shoulders running up to a soft tip, pointing up and to the left
    tip, reach = np.deg2rad(-122), 1.62
    alpha = math.acos(1 / reach)
    d = np.abs(((T - tip + np.pi) % (2 * np.pi)) - np.pi)
    return smooth(np.where(d < alpha, 1 / np.cos(np.minimum(alpha - d, alpha)), 1.0), 5)

def bean():
    return smooth(1 + 0.10 * np.cos(2 * T - 0.6) + 0.09 * np.cos(3 * T + 1.1), 3)

SHAPES = {
    "circle":   outline(np.ones(N)),
    "blob":     outline(bean(), sx=1.06, sy=0.94, turn=-0.25),
    "square":   outline(polygon(4, turn=np.pi / 4, round_=9), turn=np.deg2rad(-12)),
    "pill":     outline(lobes([(x, 0) for x in np.linspace(-0.42, 0.42, 9)], [0.5] * 9), turn=np.deg2rad(-8)),
    "triangle": outline(polygon(3, turn=-np.pi / 2, round_=11), turn=np.deg2rad(4)),
    "hex":      outline(polygon(6, round_=6), turn=np.deg2rad(14)),
    "cloud":    outline(smooth(lobes(*ring(5, 0.46, 0.56, turn=0.35, jitter=[0.07, -0.05, 0.04, -0.03, 0.02])), 2), sx=1.07, sy=0.95),
    "drop":     outline(drop()),
    # five more, from the reference's larger picker
    "sparkle":  outline(smooth(1 / (np.abs(np.cos(T)) ** 0.62 + np.abs(np.sin(T)) ** 0.62) ** (1 / 0.62) + 0.20, 7), turn=np.deg2rad(8)),
    "clover":   outline(smooth(lobes(*ring(4, 0.52, 0.50, turn=np.pi / 4)), 2), turn=np.deg2rad(10)),
    "bloom":   outline(smooth(lobes(*ring(7, 0.62, 0.36, turn=0.3)), 2)),
    "splat":    outline(smooth(1 + 0.24 * np.cos(6 * T), 2), turn=np.deg2rad(12)),
    "pentagon": outline(polygon(5, turn=-np.pi / 2, round_=7), turn=np.deg2rad(-10)),
}

def inside(p, poly):
    x, y = p; n = len(poly); c = False
    for i in range(n):
        x1, y1 = poly[i]; x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: c = not c
    return c

# The eyes, as in the reference at rest: two pills leaning back, the right one higher, up and to the right of centre.
EYE_W, EYE_H, LEAN = 9.0, 20.0, -24.0
def eye_points(cx, cy, s):
    pts = []
    for dx, dy in ((-8.5 * s, 4.5 * s), (8.5 * s, -4.5 * s)):
        for t in np.linspace(-1, 1, 5):
            a = math.radians(LEAN)
            for off in (-1, 1):
                px = dx + (-math.sin(a)) * (-t * EYE_H / 2 * s) + math.cos(a) * off * EYE_W / 2 * s
                py = dy + math.cos(a) * (t * EYE_H / 2 * s) + math.sin(a) * off * EYE_W / 2 * s
                pts.append((cx + px, cy + py))
    return pts

def place_eyes(poly):
    cx, cy = poly[:, 0].mean(), poly[:, 1].mean()
    h = poly[:, 1].max() - poly[:, 1].min(); w = poly[:, 0].max() - poly[:, 0].min()
    s = min(1.0, max(0.62, min(h, w) / 92 * 1.12))
    for f in np.linspace(1.0, 0.0, 41):          # start up and to the right; come back towards the middle until both fit
        ex, ey = cx + 0.17 * w * f, cy - 0.20 * h * f
        shrunk = cx + (poly - [cx, cy])[:, 0] * 0.86, cy + (poly - [cx, cy])[:, 1] * 0.86
        inner = np.stack(shrunk, 1)
        if all(inside(p, inner) for p in eye_points(ex, ey, s)): return round(ex, 1), round(ey, 1), round(s, 2)
    return round(cx, 1), round(cy, 1), round(s, 2)

out = {}
for name, poly in SHAPES.items():
    d = "M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in poly) + "Z"
    ex, ey, s = place_eyes(poly)
    out[name] = {"d": d, "eye": [ex, ey], "scale": s}
    print(f"{name:9s} eye=({ex},{ey}) scale={s} path {len(d)} chars")
json.dump({"shapes": out, "eyeW": EYE_W, "eyeH": EYE_H, "lean": LEAN}, open("/tmp/kodebots-shapes.json", "w"))

# a preview sheet to judge them by eye
from PIL import Image, ImageDraw
cell, pad = 220, 20
names = list(SHAPES)
sheet = Image.new("RGB", (cell * 5, cell * 3), "white"); d = ImageDraw.Draw(sheet)
cols = ["#111111", "#d5534a", "#6cb3a4", "#6fc16d", "#8a6a3c", "#e07f2e", "#de5598", "#5f8df0", "#8b5cf6", "#e3a637", "#777777", "#d5534a", "#5f8df0"]
k = (cell - 2 * pad) / 100
for i, name in enumerate(names):
    ox, oy = (i % 5) * cell + pad, (i // 5) * cell + pad
    d.polygon([(ox + x * k, oy + y * k) for x, y in SHAPES[name]], fill=cols[i])
    ex, ey = out[name]["eye"]; s = out[name]["scale"]
    for dx, dy in ((-8.5 * s, 4.5 * s), (8.5 * s, -4.5 * s)):
        eye = Image.new("RGBA", (int(EYE_W * s * k) + 2, int(EYE_H * s * k) + 2), (0, 0, 0, 0))
        ImageDraw.Draw(eye).rounded_rectangle([0, 0, eye.width - 1, eye.height - 1], radius=eye.width // 2, fill="white")
        eye = eye.rotate(-LEAN, expand=True, resample=Image.BICUBIC)
        sheet.paste(eye, (int(ox + (ex + dx) * k - eye.width / 2), int(oy + (ey + dy) * k - eye.height / 2)), eye)
    d.text((ox, oy + cell - 2 * pad - 4), name, fill="#888888")
sheet.save("design/reference/shapes-preview.png")
