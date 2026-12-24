import http from "node:http";
import { randomBytes } from "node:crypto";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { get, run } from "./db.ts";
import { chartSvg, readChart } from "../web/src/chart.ts";
import { readLive } from "../web/src/page-button.ts";
import { isMath, markMath } from "../web/src/math.ts";
import katex from "katex";

// A Page shared by link (as in Grok Bot): anyone with the link can read it, through the Mac's tunnel, while the
// person keeps sharing it. Only the person makes or stops a link; no Bot has a tool for it.
//
// The page is plain HTML made here, with no script at all. Its text was written by a model, and it is served from
// the same address as the interface a paired Mac opens, so nothing in it may run: the Markdown renderer escapes any
// HTML, charts are SVG drawn by chart.ts from escaped text, and the Content-Security-Policy forbids scripts,
// loading anything from elsewhere, and being framed, and sandboxes the page. It is never cached or indexed.

export function shareToken(pageId: string): string {
  const cur = get<{ share: string }>("SELECT share FROM pages WHERE id = ?", pageId)?.share;
  if (cur) return cur;
  const token = randomBytes(24).toString("base64url");
  run("UPDATE pages SET share = ? WHERE id = ?", token, pageId);
  return token;
}
export function stopSharing(pageId: string) { run("UPDATE pages SET share = '' WHERE id = ?", pageId); }

const CSS = `
:root { color-scheme: light dark; --bg: #fff; --text: #141414; --muted: #666; --line: #e3e3e3; --code: #f4f4f4; }
@media (prefers-color-scheme: dark) { :root { --bg: #161616; --text: #eee; --muted: #a0a0a0; --line: #333; --code: #222; } }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.6 -apple-system, system-ui, sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 36px 20px 60px; }
h1, h2, h3 { line-height: 1.25; } a { color: inherit; }
pre, code { font-family: ui-monospace, Menlo, monospace; font-size: 13.5px; background: var(--code); border-radius: 6px; }
pre { padding: 12px; overflow-x: auto; } code { padding: 1px 4px; } pre code { padding: 0; }
table { border-collapse: collapse; margin: 12px 0; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; } th { background: var(--code); }
blockquote { margin: 0; padding-left: 12px; border-left: 3px solid var(--line); color: var(--muted); }
figure { margin: 14px 0; } .math.wide { display: block; overflow-x: auto; text-align: center; padding: 6px 0; }
.live { display: inline-flex; flex-direction: column; gap: 2px; min-width: 150px; max-width: 100%; padding: 10px 14px; margin: 4px 10px 10px 0; border: 1px solid var(--line); border-radius: 14px; vertical-align: top; }
.live-label { color: var(--muted); font-size: 13px; } .live-value { font-size: 22px; font-weight: 600; overflow-wrap: anywhere; }
footer { margin-top: 40px; color: var(--muted); font-size: 13px; }
`;
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function render(title: string, content: string, updated: number): string {
  const body = renderToStaticMarkup(h(Markdown, {
    remarkPlugins: [remarkGfm],
    components: {
      // Pictures are not loaded (the policy would block them anyway): their text is shown instead.
      img: ({ alt }: { alt?: string }) => h("span", null, `[image: ${alt || "picture"}]`),
      a: ({ href, children }: { href?: string; children?: unknown }) => h("a", { href, rel: "noopener noreferrer nofollow" }, children as any),
      // A formula is drawn here as MathML, which needs no script and no fonts. `trust` is off: it can hold no link.
      code: ({ className, children }: any) => {
        const text = String(children ?? "");
        if (!isMath(text)) return h("code", { className }, children);
        try { return h("span", { className: text[1] === "D" ? "math wide" : "math", dangerouslySetInnerHTML: { __html: katex.renderToString(text.slice(2), { output: "mathml", displayMode: text[1] === "D", throwOnError: true, trust: false, maxExpand: 200 }) } }); }
        catch { return h("code", null, text.slice(2)); }
      },
      pre: ({ node, children }: any) => {
        const code = node?.children?.[0];
        if (code?.properties?.className?.includes?.("language-chart")) {
          const spec = readChart(String(code.children?.[0]?.value ?? ""));
          if (spec) return h("figure", { dangerouslySetInnerHTML: { __html: chartSvg(spec, "var(--text)", "var(--line)") } });
        }
        // A Page's buttons are its owner's: a reader of the link is shown none.
        if (code?.properties?.className?.includes?.("language-button")) return null;
        // A live value shows what was saved with the Page: a reader of the link reads nothing from any app.
        if (code?.properties?.className?.includes?.("language-live")) {
          const v = readLive(String(code.children?.[0]?.value ?? ""));
          if (v) return h("div", { className: "live" }, h("span", { className: "live-label" }, v.label), h("span", { className: "live-value" }, v.value || "–"));
        }
        return h("pre", null, children);
      },
    } as any,
  }, markMath(content)));
  const heading = /^\s*# /.test(content) ? "" : `<h1>${escape(title)}</h1>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow"><title>${escape(title)}</title><style>${CSS}</style></head>` +
    `<body><main>${heading}${body}<footer>Shared from KodeBots · updated ${escape(new Date(updated).toUTCString())}</footer></main></body></html>`;
}

/** GET /p/<token> through the tunnel. An unknown or stopped link is simply not found. */
export function serveShared(_req: http.IncomingMessage, res: http.ServerResponse, token: string) {
  const page = token.length >= 20 ? get<{ title: string; content: string; updated: number }>("SELECT title, content, updated FROM pages WHERE share = ? AND share != ''", token) : null;
  const headers = {
    "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox",
  };
  if (!page) { res.writeHead(404, { ...headers, "content-type": "text/plain" }).end("This Page is not shared, or the link was stopped."); return; }
  res.writeHead(200, { ...headers, "content-type": "text/html; charset=utf-8" }).end(render(page.title, page.content, page.updated));
}
