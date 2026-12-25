export type Bot = {
  id: string; name: string; color: string; job: string; provider_id: string; model: string; effort: string;
  network: number; browser: number; pinned: number; hidden: number; section: string; shape: string; avatar: number;
  is_primary: number; notifications: number; auto_review: number; label: string; timezone: string; read_at?: number;
  running: boolean; queued: number; /** Of those, the ones not shown in the chat as a waiting message. */ queuedOther: number; attention: boolean; unread: boolean; preview: string; lastTs: number;
};
export type Provider = { id: string; name: string; kind: string; base_url: string | null; hasKey: boolean; /** One the person added, which can be removed. */ added: boolean };
export type Skill = { id: string; name: string; description: string; body: string };
export type Item = { id: string; bot_id: string; ts: number; kind: string; data: any; group_id: string };
export type Routine = {
  id: string; name: string; prompt: string; kind: "schedule" | "webhook" | "email" | "slack" | "watch"; schedule: any; scheduleText: string;
  trigger?: {
    source?: "generic" | "github" | "linear"; from?: string; subject?: string; channel?: string; contains?: string;
    target?: "page" | "app"; url?: string; connector?: string; tool?: string; args?: Record<string, unknown>; minutes?: number;
  }; hookPublic?: boolean;
  /** For a routine that watches a page or an app: when it last looked, and what went wrong if that failed. */
  watch?: { checked: number | null; error: string; changed: number | null };
  enabled: number; next_run: number | null; last_run: number | null; fresh: number; /** A one-time routine whose time has passed. */ finished: boolean; hookUrl?: string; builtin?: string;
  runs: { ts: number; status: string; summary: string; cost: number | null }[];
};
export type Connector = {
  id: string; name: string; description: string; kind: "remote" | "command"; url: string | null; command: string | null; args: string[];
  status: { state: "idle" | "connected" | "needs-sign-in" | "error"; authUrl?: string; error?: string };
  /** The Bots it is switched on for.*/ bots?: string[]; /** The Bots that may only read there. */ readers?: string[];
};
export type Template = { name: string; job: string; routine?: { name: string; prompt: string; schedule: any } };
export type Team = { name: string; group: string; about: string; bots: { name: string; color: string; shape: string; job: string }[] };
export type Settings = {
  about_you: string; theme: "dark" | "light" | "system"; accent: "bot" | "neutral"; daily_cap_usd: number; model_prices: Record<string, { input: number; output: number }>; rollover_tokens: number;
  review_rules: { mode: "allow" | "ask"; text: string }[];
  /** The clock routines keep when a Bot has none of its own; "" follows the Mac's, which is `mac_timezone`. */
  timezone: string; mac_timezone: string;
};
export type GroupChat = { id: string; name: string; memberIds: string[]; running: boolean; preview: string; lastTs: number; unread: boolean; read_at?: number };
export type State = {
  groups: GroupChat[];
  bots: Bot[]; providers: Provider[]; skills: Skill[]; connectors: Connector[]; templates: Template[]; teams: Team[];
  settings: Settings; claudeModels: string[];
  /** Since when everything is stopped ("Stop everything"); 0 when it is not. */ held?: number;
  /** Set when this interface is opened from another Mac through the phone door (see server/mobile.ts). */
  limited?: boolean;
};

/** True when this interface is opened from another Mac through the phone door. That door refuses the Mac-only
 *  parts (keys, the vault, connector and channel setup, pairing, backups, the Mac's screen), so they are left out. */
// The Mac's own interface is always plain http on this Mac; the door is always https, so this is known before the first answer.
export const door = { limited: location.protocol === "https:" };
// Through the door, this window's theme and accent are its own, kept in this browser: the Mac's are the Mac's.
const LOOK = "botclaw.look";
export function localLook(): Partial<Settings> { try { return JSON.parse(localStorage.getItem(LOOK) ?? "{}"); } catch { return {}; } }
export function saveLocalLook(p: Partial<Settings>) { try { localStorage.setItem(LOOK, JSON.stringify({ ...localLook(), ...p })); } catch { /* not kept */ } }
export type Detail = {
  bot: Bot; items: Item[]; /** Earlier messages exist that are not loaded yet. */ more?: boolean; memory: { id: string; text: string }[];
  rules: { id: string; kind: string; pattern: string }[]; routines: Routine[];
  browser: { open: boolean; url: string; headed: boolean; hasShot: boolean; recording: { botId: string; steps: number; started: number } | null };
  connectorIds: string[]; pages: { id: string; title: string; updated: number; shared?: number }[];
};

/** An earlier version of a Page: when it was written, and by whom ("" when that is not known). */
export type PageVersion = { id: string; ts: number; by: "you" | "bot" | ""; title: string; size: number };

/** A request that was refused (`status`) or that nothing answered (no status). */
export class ApiError extends Error { status?: number; constructor(message: string, status?: number) { super(message); this.status = status; } }
/** `fetch`, with words for a person when nothing answers: a browser says "Failed to fetch" or "Load failed". */
const reach = (url: string, init: RequestInit) => fetch(url, init).catch(() => {
  throw new ApiError(door.limited ? "That Mac did not answer. Check that it is awake, then try again." : "KodeBots did not answer. It may be starting again; try once more in a moment.");
});
export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await reach(url, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  return data;
}
export async function upload(url: string, file: Blob, method = "POST"): Promise<any> {
  const res = await reach(url, { method, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Upload failed (${res.status})`, res.status);
  return data;
}
/** Loads something the window cannot do without. A refusal goes to `failed`; when nothing answers it asks again every few
 *  seconds, so a chat opened while the connection is down fills in by itself. Answers how to stop asking. */
export function untilLoaded(load: () => Promise<unknown>, failed: (e: ApiError) => void) {
  let left = false, timer: number | undefined;
  const go = () => load().catch((e) => { if (left) return; if (e instanceof ApiError && e.status === undefined) timer = window.setTimeout(go, 2500); else failed(e); });
  void go();
  return () => { left = true; clearTimeout(timer); };
}
