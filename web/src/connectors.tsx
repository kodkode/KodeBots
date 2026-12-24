import { useEffect, useRef, useState } from "react";
import { api, type Connector, type State } from "./api.ts";
import { AppTile, Modal } from "./ui.tsx";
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

function Row({ c, refresh }: { c: Connector; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [label, cls] = STATUS[c.status.state];
  const test = async () => {
    setBusy(true);
    try { setResult(await api("POST", `/api/connectors/${c.id}/test`, {})); } catch (e: any) { setResult({ ok: false, error: e.message }); }
    await refresh();
    setBusy(false);
  };
  return (
    <div className="card">
      <div className="row between">
        <span><strong>{c.name}</strong> <span className="muted small">{c.kind === "remote" ? c.url : [c.command, ...c.args].join(" ")}</span></span>
        <span className={"pill " + cls}>{label}</span>
      </div>
      {c.description && <p className="small" style={{ margin: 0 }}>{c.description}</p>}
      {c.status.state === "needs-sign-in" && c.status.authUrl && (
        <p className="note">This service wants you to sign in. <a href={c.status.authUrl} target="_blank" rel="noreferrer">Open the sign-in page</a>, then come back here.</p>
      )}
      {result && !result.ok && c.status.state !== "needs-sign-in" && <p className="error small">{result.error}</p>}
      {result?.ok && (
        <div className="toollist">
          {result.tools.length} tool{result.tools.length === 1 ? "" : "s"}:
          {result.tools.map((t: any) => <div key={t.name}><code>{t.name}</code> <span className="muted">{t.description}</span></div>)}
        </div>
      )}
      <div className="row">
        <button disabled={busy} onClick={test}>{busy ? "Connecting…" : "Connect and list tools"}</button>
        <button onClick={() => void sure(`Remove ${c.name}?`, { text: "Its saved secrets and your always-allow answers for it are deleted.", yes: "Remove", danger: true }).then((ok) => { if (ok) void api("DELETE", `/api/connectors/${c.id}`).then(refresh); })}>Remove</button>
      </div>
    </div>
  );
}

// Hosted connectors known to exist (looked up November 2026). All three sign in with OAuth and need a
// client ID you register with the service; "Add" fills in the address and opens the sign-in options.
export const FEATURED = [
  { name: "gmail", title: "Gmail", description: "Search, read, draft and manage email.", url: "https://gmailmcp.googleapis.com/mcp/v1", color: "#d5534a" },
  { name: "google-calendar", title: "Google Calendar", description: "Search events and schedule meetings.", url: "https://calendarmcp.googleapis.com/mcp/v1", color: "#5f8df0" },
  { name: "slack", title: "Slack", description: "Search and read channels, send messages.", url: "https://mcp.slack.com/mcp", color: "#8b5cf6" },
];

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
  useEffect(() => { const a = FEATURED.find((x) => x.name === start); if (a) prefill(a); }, []); // eslint-disable-line
  const installed = new Set(state.connectors.map((c) => c.url));

  return (
    <Modal title="Connect apps" wide onClose={close}>
        <p className="muted small">
          A connector links Bots to an app or service through an MCP server, the standard most services publish.
          After adding one, switch it on for each Bot that should use it under that Bot’s Details. Every call a Bot makes shows you an approval card.
        </p>
        {state.connectors.length === 0 && <p className="muted small">No connectors yet.</p>}
        {state.connectors.map((c) => <Row key={c.id} c={c} refresh={refresh} />)}

        <div className="field-label">Featured</div>
        <div className="catalog">
          {FEATURED.map((a) => (
            <div className="catalog-row" key={a.name}>
              <AppTile name={a.title} />
              <span className="catalog-text"><strong>{a.title}</strong><span className="muted small clamp1">{a.description}</span></span>
              <button className="pill" disabled={installed.has(a.url)} onClick={() => prefill(a)}>{installed.has(a.url) ? "Added" : "Add"}</button>
            </div>
          ))}
        </div>
        <p className="muted small">These need a client ID and secret from the service (a Google Cloud OAuth client, or a Slack app). Any other MCP server can be added below.</p>

        <h3>Add a connector</h3>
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
            <button type="button" className={f.kind === "remote" ? "active" : ""} onClick={() => set({ kind: "remote" })}>Remote (a URL)</button>
            <button type="button" className={f.kind === "command" ? "active" : ""} onClick={() => set({ kind: "command" })}>Command (runs on this Mac)</button>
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
                <p className="muted small">If the service asks for a redirect address, use <code>http://localhost:8787/oauth/callback</code>.</p>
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
            <button className="primary">Add connector</button>
          </div>
        </form>
    </Modal>
  );
}
