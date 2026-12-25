import { useEffect, useRef, useState } from "react";
import { api, door, type Bot, type Connector, type State } from "./api.ts";
import { AppTile, Avatar, Modal } from "./ui.tsx";
import { sure } from "./ask-box.tsx";

type Pair = { name: string; value: string };
const STATUS: Record<string, [string, string]> = {
  connected: ["Connected", "ok"], idle: ["Not connected yet", ""], "needs-sign-in": ["Needs sign-in", "warn"], error: ["Error", "bad"],
};

function Pairs({ label, hint, pairs, set, namePh }: { label: string; hint: string; pairs: Pair[]; set: (p: Pair[]) => void; namePh: string }) {
  return (
    <div className="form">
      <span className="muted small">{label} <span>{hint}</span></span>
      {pairs.map((p, i) => (
        <div className="row" key={i}>
          <input placeholder={namePh} value={p.name} onChange={(e) => set(pairs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
          <input type="password" autoComplete="off" placeholder="Value (stored privately)" value={p.value}
            onChange={(e) => set(pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          <button type="button" onClick={() => set(pairs.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <div><button type="button" onClick={() => set([...pairs, { name: "", value: "" }])}>Add {namePh.toLowerCase()}</button></div>
    </div>
  );
}

/** The page a service names for signing in. Only a web page is ever opened. */
export const signInPage = (url?: string) => { try { return ["https:", "http:"].includes(new URL(url ?? "").protocol) ? url : undefined; } catch { return undefined; } };

function Row({ c, state, refresh, fresh }: { c: Connector; state: State; refresh: () => Promise<void>; /** Just added here with Connect. */ fresh: boolean }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState("");
  const [label, cls] = STATUS[c.status.state];
  const title = appTitle(c), page = c.status.state === "needs-sign-in" ? signInPage(c.status.authUrl) : undefined;
  const test = async () => {
    setBusy(true); setErr("");
    try { setResult(await api("POST", `/api/connectors/${c.id}/test`, {})); } catch (e: any) { setResult({ ok: false, error: e.message }); }
    await refresh();
    setBusy(false);
  };
  // Signed in, in the browser: finish connecting here, without another press.
  const was = useRef(c.status.state);
  useEffect(() => {
    const before = was.current;
    was.current = c.status.state;
    if (before === "needs-sign-in" && c.status.state === "idle") void test();
  }, [c.status.state]); // eslint-disable-line
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (fresh) { box.current?.scrollIntoView({ block: "center", behavior: "smooth" }); void test(); } }, []); // eslint-disable-line
  const on = new Set(c.bots ?? []);
  const give = (id: string) => {
    const ids = state.connectors.filter((x) => (x.id === c.id ? !on.has(id) : x.bots?.includes(id))).map((x) => x.id);
    setErr("");
    api("PUT", `/api/bots/${id}/connectors`, { ids }).then(refresh).catch((e) => setErr(e.message));
  };
  return (
    <div className="card app-card" ref={box}>
      <div className="catalog-row">
        <AppTile name={title} />
        <span className="catalog-text"><strong>{title}</strong><span className="muted small clamp1">{c.kind === "remote" ? c.url : [c.command, ...c.args].join(" ")}</span></span>
        <span className={"pill " + (busy ? "" : cls)}>{busy ? "Connecting…" : label}</span>
      </div>
      {c.description && <p className="small" style={{ margin: 0 }}>{c.description}</p>}
      {page && !busy && (
        <div className="app-signin">
          <a className="button primary" href={page} target="_blank" rel="noreferrer">Sign in to {title}</a>
          <span className="muted small">Its page opens in your browser. When you are done there, this finishes by itself.</span>
        </div>
      )}
      {result && !result.ok && c.status.state !== "needs-sign-in" && <p className="error small">{result.error}</p>}
      {c.status.state === "connected" && state.bots.length > 0 && (
        <div className="app-bots" role="group" aria-label={`Bots that may use ${title}`}>
          <span className="muted small">{on.size ? "Bots that may use it:" : "No Bot may use it yet. Choose who may:"}</span>
          <div className="chips pick">
            {state.bots.map((b) => <button key={b.id} type="button" className={"chip" + (on.has(b.id) ? " on" : "")} aria-pressed={on.has(b.id)} onClick={() => give(b.id)}><Avatar bot={b} size={16} /><span dir="auto">{b.name.trim()}</span>{on.has(b.id) && c.readers?.includes(b.id) && <span className="muted">only reads</span>}</button>)}
          </div>
          {on.size > 0 && <span className="muted small">In a Bot’s Details you can let it only read here.</span>}
        </div>
      )}
      {err && <p className="error small">{err}</p>}
      {result?.ok && (
        <details className="toollist">
          <summary className="muted small">What it can do: {result.tools.length} tool{result.tools.length === 1 ? "" : "s"}</summary>
          {result.tools.map((t: any) => <div key={t.name}><code>{t.name}</code>{t.reads && <span className="muted"> · only reads</span>} <span className="muted">{t.description}</span></div>)}
        </details>
      )}
      <div className="row">
        {!page && <button disabled={busy} onClick={test}>{busy ? "Connecting…" : c.status.state === "connected" ? "Check again" : "Connect"}</button>}
        <button onClick={() => void sure(`Remove ${title}?`, { text: "Its saved secrets and your always-allow answers for it are deleted.", yes: "Remove", danger: true }).then((ok) => { if (ok) void api("DELETE", `/api/connectors/${c.id}`).then(refresh, (e) => setErr(e.message)); })}>Remove</button>
      </div>
    </div>
  );
}

// Hosted connectors, each address read on the service's own pages. The first four (December 2026) let KodeBots register
// itself, so signing in is all there is to do. The last three (November 2026) need a client ID you make with the
// service: "Set up" fills in the address and opens the sign-in options.
export const FEATURED: { name: string; title: string; description: string; url: string; /** Signing in is enough. */ easy?: boolean }[] = [
  { name: "notion", title: "Notion", description: "Search, read and write your pages.", url: "https://mcp.notion.com/mcp", easy: true },
  { name: "todoist", title: "Todoist", description: "Find, add and check off tasks.", url: "https://ai.todoist.net/mcp", easy: true },
  { name: "linear", title: "Linear", description: "Find, create and update issues.", url: "https://mcp.linear.app/mcp", easy: true },
  { name: "monday", title: "monday.com", description: "Boards and items. An admin may have to allow it.", url: "https://mcp.monday.com/mcp", easy: true },
  { name: "gmail", title: "Gmail", description: "Search, read, draft and manage email.", url: "https://gmailmcp.googleapis.com/mcp/v1" },
  { name: "google-calendar", title: "Google Calendar", description: "Search events and schedule meetings.", url: "https://calendarmcp.googleapis.com/mcp/v1" },
  { name: "slack", title: "Slack", description: "Search and read channels, send messages.", url: "https://mcp.slack.com/mcp" },
];

/** Under an app a Bot has: may it change things there, or only look? The server holds it to that before any approval. */
export function OnlyReads({ bot, c, call }: { bot: Bot; c: Connector; call: (method: string, url: string, body?: unknown) => Promise<any> }) {
  const only = !!c.readers?.includes(bot.id), name = bot.name.trim(), title = appTitle(c);
  const [note, setNote] = useState(""), [busy, setBusy] = useState(false);
  const set = async (to: boolean) => {
    setBusy(true); setNote("");
    try {
      await call("PUT", `/api/bots/${bot.id}/connectors/${c.id}/reads`, { only: to });
      if (!to || c.status.state === "needs-sign-in") return;
      const r = await api("POST", `/api/connectors/${c.id}/test`, {});
      if (!r.ok) return;
      const n = r.tools.filter((t: any) => t.reads).length, all = r.tools.length;
      setNote(n ? `${name} can use ${n} of its ${all} tools.` : `${title} does not say which of its tools only read, so ${name} can use none of them now.`);
    } catch { /* said at the top of the window */ } finally { setBusy(false); }
  };
  return (
    <div className="only-reads">
      <label><input type="checkbox" checked={only} disabled={door.limited || busy} onChange={(e) => void set(e.target.checked)} /> <span>Only read in {title}, never change or send anything</span></label>
      {note && <p className="muted small" role="status">{note}</p>}
    </div>
  );
}

export function Connectors({ state, refresh, close, start }: { state: State; refresh: () => Promise<void>; close: () => void; /** Opened for this app (its name in FEATURED): its form is filled in already. */ start?: string | null }) {
  const blank = { name: "", description: "", kind: "remote" as "remote" | "command", url: "", command: "", args: "", client_id: "", client_secret: "" };
  const [f, setF] = useState(blank);
  const [headers, setHeaders] = useState<Pair[]>([]);
  const [env, setEnv] = useState<Pair[]>([]);
  const [err, setErr] = useState("");
  const set = (patch: Partial<typeof blank>) => setF((cur) => ({ ...cur, ...patch }));
  const clean = (p: Pair[]) => p.filter((x) => x.name.trim());
  const [oauthOpen, setOauthOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const prefill = (a: typeof FEATURED[number]) => {
    setF({ ...blank, kind: "remote", name: a.name, description: a.description, url: a.url });
    setOauthOpen(true);
    requestAnimationFrame(() => formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };
  const [adding, setAdding] = useState("");
  const [fresh, setFresh] = useState(""); // the id of the one just added with Connect: it goes on to sign in by itself
  const [listErr, setListErr] = useState("");
  const connect = async (a: typeof FEATURED[number]) => {
    setAdding(a.name); setListErr("");
    try {
      const { id } = await api("POST", "/api/connectors", { name: a.name, description: a.description, kind: "remote", url: a.url });
      setFresh(id);
      await refresh();
    } catch (e: any) { setListErr(e.message); } finally { setAdding(""); }
  };
  // Asked for by name (from "@" in a message): one that needs a client ID has its form filled in, another has its button in reach.
  const wanted = useRef<HTMLButtonElement>(null);
  useEffect(() => { const a = FEATURED.find((x) => x.name === start); if (a && !a.easy) prefill(a); else wanted.current?.focus(); }, []); // eslint-disable-line
  const installed = new Set(state.connectors.map((c) => c.url));

  return (
    <Modal title="Connect apps" wide onClose={close}>
        <p className="muted small">Your Bots can work in the apps you use. Connect one, then choose which Bots may use it. What they do there asks you first, except what you always allow or Auto Review lets through.</p>
        {state.connectors.map((c) => <Row key={c.id} c={c} state={state} refresh={refresh} fresh={c.id === fresh} />)}

        <div className="field-label">Apps</div>
        <div className="catalog">
          {FEATURED.map((a) => (
            <div className="catalog-row" key={a.name}>
              <AppTile name={a.title} />
              <span className="catalog-text"><strong>{a.title}</strong><span className="muted small clamp1" title={a.description}>{a.description}</span></span>
              <button className="pill" ref={a.name === start ? wanted : undefined} disabled={installed.has(a.url) || !!adding} onClick={() => (a.easy ? void connect(a) : prefill(a))} aria-label={`${a.easy ? "Connect" : "Set up"} ${a.title}`}>
                {installed.has(a.url) ? "Added" : adding === a.name ? "Adding…" : a.easy ? "Connect" : "Set up…"}</button>
            </div>
          ))}
        </div>
        {listErr && <p className="error small">{listErr}</p>}
        <p className="muted small">Gmail, Google Calendar and Slack first need a client ID you make with Google or Slack. Any other service with an MCP server, the standard most of them publish, can be added below.</p>

        <h3>Add another</h3>
        <form className="form" ref={formRef} onSubmit={async (e) => {
          e.preventDefault();
          setErr("");
          try {
            await api("POST", "/api/connectors", {
              name: f.name, description: f.description, kind: f.kind,
              ...(f.kind === "remote"
                ? { url: f.url, headers: clean(headers), client_id: f.client_id, client_secret: f.client_secret }
                : { command: f.command, args: f.args.split("\n").map((a) => a.trim()).filter(Boolean), env: clean(env) }),
            });
            setF(blank); setHeaders([]); setEnv([]);
            await refresh();
          } catch (e: any) { setErr(e.message); }
        }}>
          <div className="seg">
            <button type="button" className={f.kind === "remote" ? "active" : ""} onClick={() => set({ kind: "remote" })}>Web address</button>
            <button type="button" className={f.kind === "command" ? "active" : ""} onClick={() => set({ kind: "command" })}>Program on this Mac</button>
          </div>
          <div className="two">
            <label>Name<input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="gmail" required /></label>
            <label>What it is for<input value={f.description} onChange={(e) => set({ description: e.target.value })} placeholder="Read and draft my email" /></label>
          </div>
          {f.kind === "remote" ? (
            <>
              <label>Server URL<input value={f.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…/mcp" required /></label>
              <Pairs label="Headers" hint="For services that give you a token, e.g. Authorization: Bearer …" pairs={headers} set={setHeaders} namePh="Header" />
              <details open={oauthOpen} onToggle={(e) => setOauthOpen((e.target as HTMLDetailsElement).open)}>
                <summary className="muted small">Sign-in (OAuth) options</summary>
                <p className="muted small">Most services that use sign-in need nothing here. Fill these only if the service gave you a client ID.</p>
                <div className="two">
                  <label>Client ID<input value={f.client_id} onChange={(e) => set({ client_id: e.target.value })} /></label>
                  <label>Client secret<input type="password" autoComplete="off" value={f.client_secret} onChange={(e) => set({ client_secret: e.target.value })} /></label>
                </div>
                <p className="muted small">If the service asks for a redirect address, use <code>{`http://localhost:${location.port || 8787}/oauth/callback`}</code>.</p>
              </details>
            </>
          ) : (
            <>
              <p className="note">A command connector is a program started on this Mac with your own access, outside the Bots’ sandbox. Only add ones you trust.</p>
              <label>Command<input value={f.command} onChange={(e) => set({ command: e.target.value })} placeholder="npx" required /></label>
              <label>Arguments, one per line<textarea rows={3} value={f.args} onChange={(e) => set({ args: e.target.value })} /></label>
              <Pairs label="Environment variables" hint="Tokens and settings the program needs." pairs={env} set={setEnv} namePh="Variable" />
            </>
          )}
          {err && <p className="error">{err}</p>}
          <div className="row end">
            <button type="button" onClick={close}>Done</button>
            <button className="primary">Add</button>
          </div>
        </form>
    </Modal>
  );
}

export const appTitle = (c: Connector) => FEATURED.find((a) => a.url === c.url)?.title ?? c.name;

/** Over the message box: an app this Bot, or one in this group, uses wants you to sign in, often because the last sign-in ran out while the
 *  Bot was at work. Once you have, the Bot can be told to go on with one press. */
export function SignInAgain({ apps, busy, goOn }: { apps: Connector[]; busy: boolean; goOn: (text: string, apps: Connector[]) => Promise<void> }) {
  const [asked, setAsked] = useState<string[]>([]), [sent, setSent] = useState(false); // apps seen here wanting it
  const wants = apps.filter((c) => c.status.state === "needs-sign-in"), key = wants.map((c) => c.id).join();
  useEffect(() => { if (key) setAsked((a) => [...new Set([...a, ...key.split(",")])]); }, [key]);
  const done = apps.filter((c) => asked.includes(c.id) && (c.status.state === "idle" || c.status.state === "connected"));
  // The Bot is at work again: whatever it was told, the offer has served.
  useEffect(() => { if (busy && !key) setAsked([]); }, [busy, key]);
  if (wants.length) return <>{wants.map((c) => {
    const page = signInPage(c.status.authUrl), title = appTitle(c);
    return <div className="nomodel" role="status" key={c.id}><span>{title} wants you to sign in{page ? "." : ", on the Mac KodeBots runs on."}</span>
      {page && <a className="button small-button" href={page} target="_blank" rel="noreferrer">Sign in to {title}</a>}</div>;
  })}</>;
  if (!done.length || busy) return null;
  const names = done.map(appTitle).join(" and ");
  return <div className="nomodel" role="status"><span>Signed in to {names}.</span>
    <button className="pill" disabled={sent} onClick={() => { setSent(true); void goOn(`I've signed in to ${names}. Please go on.`, done).then(() => setAsked([]), () => {}).finally(() => setSent(false)); }}>Tell it to go on</button></div>;
}
