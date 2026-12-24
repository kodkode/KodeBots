import { useRef, useState, useSyncExternalStore } from "react";
import { useOverlay } from "./overlay.ts";

// The app's own "Are you sure?" and "What should it be called?", in place of the browser's grey boxes. Each is asked
// from anywhere with a promise, and answered in the window drawn by <AskBox/>.
type Question = { title: string; text?: string; yes: string; no: string; danger?: boolean; field?: { value: string; placeholder?: string; long?: boolean; mayBeEmpty?: boolean } };
type Asked = Question & { id: number; answer: (v: string | null) => void };
let line: Asked[] = [], ids = 0;
const watchers = new Set<() => void>();
const set = (next: Asked[]) => { line = next; watchers.forEach((f) => f()); };
const put = (q: Question) => new Promise<string | null>((answer) => set([...line, { ...q, id: ++ids, answer }]));

/** True when the person chose to go ahead. `yes` names what the button does. */
export const sure = (title: string, o: { text?: string; yes: string; danger?: boolean }) =>
  put({ title, text: o.text, yes: o.yes, no: "Cancel", danger: o.danger }).then((v) => v !== null);
/** A line of text, or null when the person changed their mind. */
export const askText = (title: string, o: { value?: string; placeholder?: string; yes?: string; long?: boolean; text?: string; mayBeEmpty?: boolean } = {}) =>
  put({ title, text: o.text, yes: o.yes ?? "Save", no: "Cancel", field: { value: o.value ?? "", placeholder: o.placeholder, long: o.long, mayBeEmpty: o.mayBeEmpty } });

export function AskBox() {
  const q = useSyncExternalStore((f) => { watchers.add(f); return () => { watchers.delete(f); }; }, () => line[0]);
  return q ? <Box key={q.id} q={q} /> : null;
}
function Box({ q }: { q: Asked }) {
  const [text, setText] = useState(q.field?.value ?? "");
  const box = useRef<HTMLFormElement>(null);
  const answer = (v: string | null) => { set(line.filter((x) => x.id !== q.id)); q.answer(v); };
  useOverlay(box, () => answer(null));
  const ready = !q.field || q.field.mayBeEmpty || !!text.trim();
  return (
    <div className="overlay ask-over" onMouseDown={(e) => { if (e.target === e.currentTarget) answer(null); }}>
      <form className="modal ask-box" role={q.field ? "dialog" : "alertdialog"} aria-modal="true" aria-label={q.title} ref={box} onSubmit={(e) => { e.preventDefault(); if (ready) answer(text); }}>
        <h2 dir="auto">{q.title}</h2>
        {q.text && <p className="muted">{q.text}</p>}
        {q.field && (q.field.long
          ? <textarea dir="auto" autoFocus rows={3} value={text} placeholder={q.field.placeholder} aria-label={q.title} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (ready) answer(text); } }} />
          : <input dir="auto" autoFocus value={text} placeholder={q.field.placeholder} aria-label={q.title} maxLength={120} onFocus={(e) => e.target.select()} onChange={(e) => setText(e.target.value)} />)}
        <div className="row end">
          <button type="button" onClick={() => answer(null)}>{q.no}</button>
          {/* For something that cannot be undone the keyboard starts on neither button, so a stray Return does nothing. */}
          <button className={"primary" + (q.danger ? " destroy" : "")} disabled={!ready} autoFocus={!q.field && !q.danger}>{q.yes}</button>
        </div>
      </form>
    </div>
  );
}
