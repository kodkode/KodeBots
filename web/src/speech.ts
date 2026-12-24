import { useSyncExternalStore } from "react";

// Reading aloud with this Mac's own voices: voice memos and "Read aloud" on an answer. Nothing leaves the Mac and
// nothing is recorded. One thing is read at a time; starting another stops the first.
let now: string | null = null;
const watchers = new Set<() => void>();
const set = (id: string | null) => { if (now === id) return; now = id; watchers.forEach((f) => f()); };
const watch = (f: () => void) => { watchers.add(f); return () => { watchers.delete(f); }; };

export const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
/** True while the thing with this id is being read. */
export const useReading = (id: string) => useSyncExternalStore(watch, () => now === id);

export function stopReading(id?: string) {
  if (id !== undefined && now !== id) return;
  if (canSpeak) speechSynthesis.cancel();
  set(null);
}
export function readAloud(id: string, text: string) {
  if (!canSpeak) return;
  if (now === id) return stopReading();
  speechSynthesis.cancel();
  const parts = inParts(spoken(text));
  if (!parts.length) return;
  set(id);
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    // Hebrew is read by a Hebrew voice; anything else by the Mac's usual one.
    if ((part.match(/[\u0590-\u05FF]/g) ?? []).length > (part.match(/[A-Za-z]/g) ?? []).length) u.lang = "he-IL";
    u.onerror = () => { if (now === id) set(null); };
    if (i === parts.length - 1) u.onend = () => { if (now === id) set(null); };
    speechSynthesis.speak(u);
  });
}

/** Markdown as it would be said: no signs, code named rather than spelled out, links by their words. */
export function spoken(text: string): string {
  return text.replace(/```[^]*?(```|$)/g, "\n(A block of code.)\n")
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, "")
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row: string) => row.split("|").map((c) => c.trim()).filter(Boolean).join(", ") + ".")
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, "$1").replace(/https?:\/\/(?:www\.)?([^\s/)]+)\S*/g, "$1")
    .replace(/^[ \t]*(?:[-*+]|#{1,6}|>+)[ \t]+/gm, "").replace(/[*`~]+/g, "").replace(/(^|\s)_+|_+(?=\s|$)/g, "$1").trim();
}
/** A long answer goes to the voice a few sentences at a time: some voices fall silent partway through one long piece. */
function inParts(text: string): string[] {
  const out: string[] = [];
  for (const s of text.split(/(?<=[.!?…:;])\s+|\n+/).map((x) => x.trim()).filter(Boolean)) {
    const last = out[out.length - 1];
    if (last && last.length + s.length < 220) out[out.length - 1] = `${last} ${s}`; else out.push(s);
  }
  return out;
}
