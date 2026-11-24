import { getKey, setKey, uid } from "./db.ts";

// The vault holds website logins for the Bots' browser. It lives in the same encrypted file as the API
// keys. Passwords are write-only: they go in through Settings or a Secure Form, and from then on they are
// only ever typed into a web page by this app. They are never sent to the interface, to a model, to chat
// history or to a log.
export type Login = { id: string; site: string; username: string; password: string; hint: string; created: number };

const read = (): Login[] => { try { return JSON.parse(getKey("vault") ?? "[]"); } catch { return []; } };
const write = (items: Login[]) => setKey("vault", items.length ? JSON.stringify(items) : "");

/** "https://www.Example.com/login" -> "example.com". The vault matches on this exact host. */
export function siteOf(input: string): string {
  let host = input.trim().toLowerCase();
  try { host = new URL(/^[a-z]+:\/\//.test(host) ? host : `https://${host}`).hostname; } catch {}
  return host.replace(/^www\./, "");
}

export const listLogins = () => read().map(({ password: _hidden, ...rest }) => rest);
export function saveLogin(input: { site: string; username: string; password: string; hint?: string }): string {
  const items = read();
  const site = siteOf(input.site);
  const existing = items.find((i) => i.site === site && i.username === input.username);
  if (existing) { existing.password = input.password; existing.hint = input.hint ?? existing.hint; write(items); return existing.id; }
  const id = uid();
  items.push({ id, site, username: input.username, password: input.password, hint: input.hint ?? "", created: Date.now() });
  write(items);
  return id;
}
export function updateLogin(id: string, patch: { username?: string; password?: string; hint?: string }) {
  const items = read();
  const item = items.find((i) => i.id === id);
  if (!item) return false;
  if (patch.username) item.username = patch.username;
  if (patch.password) item.password = patch.password;
  if (patch.hint !== undefined) item.hint = patch.hint;
  write(items);
  return true;
}
export function removeLogin(id: string) { write(read().filter((i) => i.id !== id)); }

/** The saved logins for the site a page is really on. Chosen by the app from the page's address, never by the model. */
export function loginsFor(pageUrl: string): Login[] {
  const url = new URL(pageUrl);
  if (url.protocol !== "https:") return []; // never type a saved password into an unencrypted page
  const site = siteOf(url.hostname);
  return read().filter((i) => i.site === site);
}

// Values typed into a Secure Form but not saved: remembered only while the app runs, so they can be
// scrubbed from anything a tool returns.
const transient = new Set<string>();
export function rememberTransient(value: string) { if (value.length >= 4) transient.add(value); }

/** Remove every known password from text before it reaches a model, the chat or the interface. */
export function scrubSecrets(text: string): string {
  if (!text) return text;
  for (const secret of [...read().map((i) => i.password), ...transient]) {
    if (secret.length >= 4 && text.includes(secret)) text = text.split(secret).join("[hidden]");
  }
  return text;
}
