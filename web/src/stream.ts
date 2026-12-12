import { useSyncExternalStore } from "react";

// What the open Bot is writing right now: its reply so far, its thinking, and a word for what it is doing.
// It is kept outside the app's own state on purpose. A reply arrives as hundreds of small pieces, and only the
// few parts of the screen that show it (the growing bubble, the activity line, voice chat) need to hear about
// each one: the sidebar and the messages already written are left alone. Pieces that arrive within one frame
// are shown together.
export type Stream = { text: string; thinking: string; activity: string };
const EMPTY: Stream = { text: "", thinking: "", activity: "" };

let latest = EMPTY;   // everything received
let shown = EMPTY;    // what the screen was last told
let timer = 0;
const listeners = new Set<() => void>();

function publish() {
  timer = 0;
  if (shown === latest) return;
  shown = latest;
  for (const tell of listeners) tell();
}
// A timer rather than an animation frame: voice chat reads the reply aloud from here, also while the window is hidden.
function set(next: Stream) { latest = next; if (!timer) timer = window.setTimeout(publish, 32); }

export const stream = {
  /** A new Bot is open, or the Bot has finished: nothing is being written. Told at once. */
  reset() { latest = EMPTY; if (timer) { clearTimeout(timer); timer = 0; } publish(); },
  /** The reply starts over (after a tool call, say). */
  clearText() { set({ ...latest, text: "", thinking: "" }); },
  add(kind: "text" | "thinking", piece: string) { set({ ...latest, [kind]: latest[kind] + piece }); },
  activity(text: string) { set({ ...latest, activity: text }); },
};

const subscribe = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; };
export const useStream = () => useSyncExternalStore(subscribe, () => shown);
