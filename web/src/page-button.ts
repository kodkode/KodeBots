// A button on a Page: a ```button block holding {"label": "...", "routine": "..."}. Pressing it asks first, then
// runs that routine of the Bot that owns the Page. Used by the Mac interface, the shared-link renderer (which
// leaves buttons out) and the server, which runs a routine only if the Page really holds a button for it.

export type PageButton = { label: string; routine: string };

export function readButton(json: string): PageButton | null {
  try {
    const v = JSON.parse(json);
    const routine = typeof v?.routine === "string" ? v.routine.trim().slice(0, 120) : "";
    if (!routine) return null;
    const label = typeof v?.label === "string" && v.label.trim() ? v.label.trim().slice(0, 60) : `Run ${routine}`;
    return { label, routine };
  } catch { return null; }
}

/** Every button a Page's Markdown holds, in order. */
export function buttonsIn(content: string): PageButton[] {
  const found: PageButton[] = [];
  for (const m of content.matchAll(/```button[ \t]*\n([\s\S]*?)\n```/g)) {
    const b = readButton(m[1]);
    if (b) found.push(b);
  }
  return found;
}
