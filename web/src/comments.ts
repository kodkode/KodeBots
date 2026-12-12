// Comments on parts of a Page, waiting to go with the next message to the Page's Bot. They live in memory only:
// a comment is an instruction for one message, so nothing is kept once it is sent or the window is reloaded.
import { useSyncExternalStore } from "react";

export type PageComment = { id: number; pageTitle: string; part: string; text: string };

let byBot: Record<string, PageComment[]> = {};
let next = 1;
const listeners = new Set<() => void>();
const NONE: PageComment[] = [];
const changed = (botId: string, list: PageComment[]) => { byBot = { ...byBot, [botId]: list }; listeners.forEach((l) => l()); };

export const commentsFor = (botId: string) => byBot[botId] ?? NONE;
export const addComment = (botId: string, c: Omit<PageComment, "id">) => changed(botId, [...commentsFor(botId), { ...c, id: next++ }].slice(-20));
export const editComment = (botId: string, id: number, text: string) => changed(botId, commentsFor(botId).map((c) => (c.id === id ? { ...c, text } : c)));
export const removeComment = (botId: string, id: number) => changed(botId, commentsFor(botId).filter((c) => c.id !== id));
export const clearComments = (botId: string) => changed(botId, NONE);
export const restoreComments = (botId: string, list: PageComment[]) => changed(botId, list);
export const useComments = (botId: string) => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => commentsFor(botId));

/** What the Bot reads under the message: each comment with the part of the Page it is about. */
export function commentsAsText(list: PageComment[]): string {
  if (!list.length) return "";
  const pages = [...new Set(list.map((c) => c.pageTitle))];
  return pages.map((title) =>
    `Comments on the Page "${title}" (change only these parts and leave the rest as it is):\n` +
    list.filter((c) => c.pageTitle === title).map((c, i) => `${i + 1}. On ${c.part}: ${c.text}`).join("\n")).join("\n\n");
}

/** A short name for the part of a Page that was clicked, in words the Bot can find in its own Markdown. */
export function describePart(el: Element, article: Element): string {
  const words = (s: string, n = 70) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n).trimEnd() + "…" : t; };
  const tag = el.tagName.toLowerCase();
  if (tag === "figure") {
    const charts = [...article.querySelectorAll("figure.md-chart")], n = charts.indexOf(el) + 1;
    const title = el.querySelector("svg title, svg text")?.textContent?.trim();
    return title ? `the chart "${words(title, 50)}"` : `chart ${n} of ${charts.length}`;
  }
  if (tag === "table" || el.classList.contains("md-table")) return `the table that starts "${words([...el.querySelectorAll("th")].map((th) => th.textContent).join(" | "), 60)}"`;
  if (/^h[1-6]$/.test(tag)) return `the heading "${words(el.textContent ?? "")}"`;
  if (tag === "li") return `the list item "${words(el.textContent ?? "")}"`;
  if (tag === "pre") return `the code block that starts "${words(el.textContent ?? "", 50)}"`;
  if (tag === "blockquote") return `the quote "${words(el.textContent ?? "")}"`;
  return `the paragraph that starts "${words(el.textContent ?? "")}"`;
}
