import { all, get, run, uid } from "./db.ts";

// Pages and their earlier versions. Everything that changes what a Page holds goes through here, so what it held
// before is kept: a Bot's save must not be able to wipe out what the person wrote.

/** How many earlier versions of a Page are kept. */
const KEEP = 30;
export type Author = "you" | "bot";
type Row = { id: string; title: string; content: string; updated: number; by: string };
export type Version = { id: string; ts: number; by: string; title: string; content: string };

/** Changes a Page and keeps what it held. False when there is no such Page. */
export function writePage(id: string, next: { title?: string; content: string }, by: Author): boolean {
  const cur = get<Row>("SELECT id, title, content, updated, by FROM pages WHERE id = ?", id);
  if (!cur) return false;
  const title = next.title ?? cur.title;
  if (cur.content === next.content) {
    // Nothing new to read: no version, and whoever wrote it stays its author.
    run("UPDATE pages SET title = ?, updated = ? WHERE id = ?", title, Date.now(), id);
    return true;
  }
  run("INSERT INTO page_versions (id, page_id, ts, by, title, content) VALUES (?, ?, ?, ?, ?, ?)", uid(), id, cur.updated, cur.by, cur.title, cur.content);
  run("UPDATE pages SET title = ?, content = ?, updated = ?, by = ? WHERE id = ?", title, next.content, Date.now(), by, id);
  // The oldest go. The person's own latest one stays however often a Bot saves after it.
  const mine = get<{ id: string }>("SELECT id FROM page_versions WHERE page_id = ? AND by = 'you' ORDER BY rowid DESC LIMIT 1", id)?.id ?? "";
  run("DELETE FROM page_versions WHERE page_id = ? AND id != ? AND id NOT IN (SELECT id FROM page_versions WHERE page_id = ? ORDER BY rowid DESC LIMIT ?)", id, mine, id, KEEP);
  return true;
}

/** A Bot saves a Page by its title: the one it has is changed, or a new one is made. */
export function savePage(botId: string, title: string, content: string): "updated" | "created" {
  const existing = get<{ id: string }>("SELECT id FROM pages WHERE bot_id = ? AND title = ? COLLATE NOCASE", botId, title);
  if (existing) { writePage(existing.id, { content }, "bot"); return "updated"; }
  run("INSERT INTO pages (id, bot_id, title, content, updated, by) VALUES (?, ?, ?, ?, ?, 'bot')", uid(), botId, title, content, Date.now());
  return "created";
}

export const versionsOf = (pageId: string) =>
  all<{ id: string; ts: number; by: string; title: string; size: number }>("SELECT id, ts, by, title, length(content) AS size FROM page_versions WHERE page_id = ? ORDER BY rowid DESC", pageId);
export const versionOf = (pageId: string, id: string) =>
  get<Version>("SELECT id, ts, by, title, content FROM page_versions WHERE page_id = ? AND id = ?", pageId, id) ?? null;

/** Puts an earlier version back. What the Page held becomes a version itself, so this can be undone. Its title stays. */
export function restoreVersion(pageId: string, id: string): boolean {
  const v = versionOf(pageId, id);
  return !!v && writePage(pageId, { content: v.content }, v.by === "bot" ? "bot" : "you");
}

export function deletePage(id: string) {
  run("DELETE FROM page_versions WHERE page_id = ?", id);
  run("DELETE FROM pages WHERE id = ?", id);
}
