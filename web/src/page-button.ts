// A button on a Page: a ```button block. Two kinds:
//   {"label": "...", "routine": "..."}                                  runs that routine of the Bot that owns the Page
//   {"label": "...", "connector": "...", "tool": "...", "arguments": {}} makes that one call in a connected app
// Pressing either asks first. For a call the question shows the app, the tool and every argument, written by the
// app from the block itself and never from the label: a Page is written by a Bot, and a Bot can be talked into
// labelling a button "Refresh" that sends mail. Used by the Mac interface, the shared-link renderer (which leaves
// buttons out) and the server, which runs only what the Page really holds.

export type RoutineButton = { label: string; routine: string };
export type CallButton = { label: string; connector: string; tool: string; arguments: Record<string, unknown> };
export type PageButton = RoutineButton | CallButton;

/** The most a call's arguments may be, as JSON: all of it is shown in the question the person answers, and a
 *  question nobody reads to the end protects nobody. */
export const MAX_CALL = 1000;

export const isCall = (b: PageButton): b is CallButton => "connector" in b;

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function readButton(json: string): PageButton | null {
  try {
    const v = JSON.parse(json);
    const routine = text(v?.routine, 120), connector = text(v?.connector, 200), tool = text(v?.tool, 200);
    if (routine) return { label: text(v?.label, 60) || `Run ${routine}`, routine };
    if (!connector || !tool) return null;
    const args = v.arguments === undefined ? {} : v.arguments;
    if (!args || typeof args !== "object" || Array.isArray(args) || JSON.stringify(args).length > MAX_CALL) return null;
    return { label: text(v?.label, 60) || `${tool} in ${connector}`, connector, tool, arguments: args };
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

const ordered = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(ordered)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, ordered((v as Record<string, unknown>)[k])]))
      : v;
/** One call, the same whatever the order of its keys: what was shown to the person is compared with what the Page holds. */
export const callKey = (connector: string, tool: string, args: unknown) => `${connector.trim().toLowerCase()}\n${tool.trim()}\n${JSON.stringify(ordered(args ?? {}))}`;
