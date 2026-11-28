// Charts in Pages (as in Grok Bot): a Bot writes a fenced ```chart block holding a small JSON spec, and it is drawn
// as an SVG picture. This file has no browser or React parts, so the server can draw the same picture for a
// shared Page. Everything from the spec is escaped: it is text a model wrote.

export type ChartSpec = {
  type: "bar" | "line" | "pie";
  title?: string;
  labels: string[];
  series: { name: string; values: number[] }[];
};

const PALETTE = ["#1285ff", "#ff9800", "#00b865", "#ff309d", "#9359ff", "#04a898"];
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** The spec, checked and trimmed to what can be drawn, or null when it is not a chart. */
export function readChart(json: string): ChartSpec | null {
  let raw: any;
  try { raw = JSON.parse(json); } catch { return null; }
  if (!raw || !["bar", "line", "pie"].includes(raw.type) || !Array.isArray(raw.labels) || !Array.isArray(raw.series)) return null;
  const labels = raw.labels.slice(0, 60).map((l: unknown) => String(l ?? ""));
  const series = raw.series.slice(0, raw.type === "pie" ? 1 : 6)
    .filter((s: any) => s && Array.isArray(s.values))
    .map((s: any) => ({ name: String(s.name ?? ""), values: labels.map((_: string, i: number) => (Number.isFinite(Number(s.values[i])) ? Number(s.values[i]) : 0)) }));
  if (!labels.length || !series.length) return null;
  return { type: raw.type, title: raw.title ? String(raw.title).slice(0, 120) : undefined, labels, series };
}

/** A round number at or above the largest value, for the top of the axis. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
const num = (v: number) => (Math.abs(v) >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e4 ? `${+(v / 1e3).toFixed(1)}k` : `${+v.toFixed(2)}`);

/** The chart as SVG markup. `ink` and `faint` are the text and line colours (CSS colours or var(...)). */
export function chartSvg(c: ChartSpec, ink = "currentColor", faint = "rgba(127,127,127,.35)"): string {
  const W = 480, H = 300, font = `font-family="system-ui, -apple-system, sans-serif" font-size="13" fill="${ink}"`;
  const title = c.title ? `<text x="0" y="16" ${font} font-size="14" font-weight="600">${esc(c.title)}</text>` : "";
  const top = c.title ? 34 : 10;
  const keys = c.series.length > 1 || c.type === "pie" ? (c.type === "pie" ? c.labels : c.series.map((s) => s.name)).slice(0, 8) : [];
  const rows = Math.ceil(keys.length / 4);
  const legend = keys.map((name, i) => `<g transform="translate(${(i % 4) * 118},${H - rows * 16 + Math.floor(i / 4) * 16 - 4})"><rect width="10" height="10" rx="2" fill="${PALETTE[i % PALETTE.length]}"/><text x="15" y="9.5" ${font}>${esc(short(name, 14))}</text></g>`).join("");
  const bottom = 24 + rows * 16;

  if (c.type === "pie") {
    const vals = c.series[0].values.map((v) => Math.max(0, v));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const r = Math.min(W, H - top - bottom) / 2 - 4, cx = W / 2, cy = top + (H - top - bottom) / 2;
    let a = -Math.PI / 2;
    const slices = vals.map((v, i) => {
      const da = (v / total) * Math.PI * 2, b = a + da;
      const large = da > Math.PI ? 1 : 0;
      const p = (t: number) => `${(cx + r * Math.cos(t)).toFixed(1)},${(cy + r * Math.sin(t)).toFixed(1)}`;
      const d = da >= Math.PI * 2 - 1e-6 ? `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0` : `M${cx},${cy}L${p(a)}A${r},${r} 0 ${large} 1 ${p(b)}Z`;
      const mid = a + da / 2; a = b;
      const pct = Math.round((v / total) * 100);
      const label = pct >= 6 ? `<text x="${(cx + r * 0.62 * Math.cos(mid)).toFixed(1)}" y="${(cy + r * 0.62 * Math.sin(mid) + 4).toFixed(1)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#fff">${pct}%</text>` : "";
      return `<path d="${d}" fill="${PALETTE[i % PALETTE.length]}" stroke="#fff" stroke-width="1.5"><title>${esc(c.labels[i])}: ${esc(num(v))}</title></path>${label}`;
    }).join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.title ?? "Pie chart")}" style="width:100%;height:auto;max-width:${W}px">${title}${slices}${legend}</svg>`;
  }

  const left = 44, right = 8, plotW = W - left - right, plotH = H - top - bottom;
  const max = niceMax(Math.max(...c.series.flatMap((s) => s.values), 0));
  const min = Math.min(0, ...c.series.flatMap((s) => s.values));
  const y = (v: number) => top + plotH - ((v - min) / (max - min || 1)) * plotH;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
    const v = min + (max - min) * f;
    return `<line x1="${left}" x2="${W - right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="${faint}" stroke-width="1"/><text x="${left - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" ${font} opacity=".7">${esc(num(v))}</text>`;
  }).join("");
  const n = c.labels.length, step = plotW / n;
  const every = Math.ceil(n / Math.floor(plotW / 60));
  const xLabels = c.labels.map((l, i) => (i % every ? "" : `<text x="${(left + step * (i + 0.5)).toFixed(1)}" y="${top + plotH + 16}" text-anchor="middle" ${font} opacity=".8">${esc(short(l, 12))}</text>`)).join("");
  let marks = "";
  if (c.type === "bar") {
    const group = step * 0.72, bw = group / c.series.length;
    marks = c.series.map((s, si) => s.values.map((v, i) => {
      const x = left + step * i + (step - group) / 2 + bw * si, y0 = y(Math.max(0, v)), h = Math.abs(y(v) - y(0));
      return `<rect x="${x.toFixed(1)}" y="${y0.toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${PALETTE[si % PALETTE.length]}"><title>${esc(s.name ? s.name + ", " : "")}${esc(c.labels[i])}: ${esc(num(v))}</title></rect>`;
    }).join("")).join("");
  } else {
    marks = c.series.map((s, si) => {
      const pts = s.values.map((v, i) => `${(left + step * (i + 0.5)).toFixed(1)},${y(v).toFixed(1)}`);
      const dots = s.values.map((v, i) => `<circle cx="${(left + step * (i + 0.5)).toFixed(1)}" cy="${y(v).toFixed(1)}" r="3" fill="${PALETTE[si % PALETTE.length]}"><title>${esc(s.name ? s.name + ", " : "")}${esc(c.labels[i])}: ${esc(num(v))}</title></circle>`).join("");
      return `<polyline points="${pts.join(" ")}" fill="none" stroke="${PALETTE[si % PALETTE.length]}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>${n <= 40 ? dots : ""}`;
    }).join("");
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.title ?? (c.type === "bar" ? "Bar chart" : "Line chart"))}" style="width:100%;height:auto;max-width:${W}px">${title}${grid}${marks}${xLabels}${legend}</svg>`;
}
