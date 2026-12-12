// Pages a Bot's own browser opened: the title, the page's own line about itself, and the picture the browser took.
// A link to one of them in the Bot's answer is shown as a preview card (as in Grok Bot). Nothing is ever loaded
// from a link in a message: a card exists only for a page the Bot itself already opened, and it is drawn from
// what was kept here.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { all, DATA_DIR, get, run } from "./db.ts";

run("CREATE TABLE IF NOT EXISTS seen_pages (bot_id TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, about TEXT NOT NULL, site TEXT NOT NULL, shot TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (bot_id, key))");

const DIR = path.join(DATA_DIR, "seen");
const KEEP = 120; // per Bot

/** The same page under small differences in how its address is written. */
function keyOf(address: string): string {
  try {
    const u = new URL(address);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.host.replace(/^www\./, "").toLowerCase() + u.pathname.replace(/\/+$/, "") + u.search;
  } catch { return ""; }
}

export type LinkCard = { url: string; title: string; about: string; site: string; shot: string };

export function rememberPage(botId: string, p: { url: string; title: string; about: string; site: string }, shot?: Buffer | null) {
  const key = keyOf(p.url);
  if (!key) return;
  let name = "";
  if (shot && shot.length < 1_500_000) {
    name = crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
    fs.mkdirSync(path.join(DIR, botId), { recursive: true });
    fs.writeFileSync(path.join(DIR, botId, name + ".jpg"), shot);
  }
  const clean = (s: string, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  run("INSERT INTO seen_pages (bot_id, key, title, about, site, shot, ts) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(bot_id, key) DO UPDATE SET title = excluded.title, about = excluded.about, site = excluded.site, shot = excluded.shot, ts = excluded.ts",
    botId, key, clean(p.title, 160), clean(p.about, 280), clean(p.site, 60), name, Date.now());
  for (const old of all<{ key: string; shot: string }>("SELECT key, shot FROM seen_pages WHERE bot_id = ? ORDER BY ts DESC LIMIT -1 OFFSET ?", botId, KEEP)) {
    run("DELETE FROM seen_pages WHERE bot_id = ? AND key = ?", botId, old.key);
    if (old.shot) fs.rmSync(path.join(DIR, botId, old.shot + ".jpg"), { force: true });
  }
}

/** The pages named in a Bot's answer that it opened itself, as cards: four at most, each once. */
export function linksIn(botId: string, text: string): LinkCard[] {
  if (!text.includes("http")) return [];
  const out: LinkCard[] = [], had = new Set<string>();
  for (const m of text.slice(0, 100_000).matchAll(/https?:\/\/[^\s<>()\[\]"'`]+/g)) {
    const url = m[0].replace(/[.,;:!?*_]+$/, "");
    const key = keyOf(url);
    if (!key || had.has(key)) continue;
    had.add(key);
    const row = get<{ title: string; about: string; site: string; shot: string }>("SELECT title, about, site, shot FROM seen_pages WHERE bot_id = ? AND key = ?", botId, key);
    if (!row) continue;
    const host = new URL(url).host.replace(/^www\./, "");
    out.push({ url, title: row.title || host, about: row.about, site: row.site || host, shot: row.shot });
    if (out.length === 4) break;
  }
  return out;
}

export function seenShot(botId: string, name: string): Buffer | null {
  if (!/^[a-f0-9]{16}$/.test(name) || !/^[\w-]+$/.test(botId)) return null;
  try { return fs.readFileSync(path.join(DIR, botId, name + ".jpg")); } catch { return null; }
}

export function forgetPages(botId: string) {
  run("DELETE FROM seen_pages WHERE bot_id = ?", botId);
  if (/^[\w-]+$/.test(botId)) fs.rmSync(path.join(DIR, botId), { recursive: true, force: true });
}

/** Signing the browser out of every site also drops the pictures of pages it saw while signed in. */
export function forgetAllPages() {
  run("DELETE FROM seen_pages");
  fs.rmSync(DIR, { recursive: true, force: true });
}
