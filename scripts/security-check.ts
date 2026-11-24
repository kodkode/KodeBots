// Re-runnable check of the app's safety boundaries. Run against a development copy:
//   BOTCLAW_DATA=/some/scratch/dir PORT=8790 node scripts/security-check.ts
// It needs that copy of the app running on PORT. Exits non-zero if any check fails.
import { runSandboxed } from "../server/sandbox.ts";
import { resolvePublic } from "../server/browser.ts";
import { DATA_DIR, ROOT } from "../server/db.ts";
import os from "node:os";

const PORT = Number(process.env.PORT ?? 8790);
const base = `http://127.0.0.1:${PORT}`;
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  <- " + detail.slice(0, 160)}`);
};
const sh = async (cmd: string, network = false) => {
  const r = await runSandboxed(cmd, { network, timeoutMs: 20_000 });
  return { ...r, out: r.output.trim() };
};
const status = async (path: string, init: RequestInit & { host?: string } = {}) => {
  // fetch() refuses to set Host, so raw requests go through node:http.
  const http = await import("node:http");
  return new Promise<number>((resolve) => {
    const req = http.request(base + path, { method: init.method ?? "GET", headers: { host: init.host ?? `localhost:${PORT}`, ...(init.headers as any) } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", () => resolve(0));
    if (init.body) req.write(init.body);
    req.end();
  });
};

console.log("-- web server");
check("rejects an unknown Host header", await status("/api/state", { host: "evil.example" }) === 403);
check("rejects a POST from another site", await status("/api/bots", { method: "POST", headers: { origin: "http://evil.example", "content-type": "application/json" }, body: "{}" }) === 403);
check("rejects a POST with no Origin", await status("/api/bots", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }) === 403);
check("file viewer refuses paths outside the workspace", await status("/api/files?path=../botclaw.db") === 400 && await status("/api/files?path=/etc/passwd") === 400);
check("sign-in callback refuses an unknown state", !(await (await fetch(`http://localhost:${PORT}/oauth/callback?code=x&state=forged`)).text()).includes("Signed in"));

console.log("-- shell sandbox, network off");
const home = os.homedir();
let r = await sh(`ls ${home}/.ssh ${home}/Documents ${home}/Library 2>&1; cat ${home}/.zshrc 2>&1`);
check("cannot read the home folder", !/\n[^:\n]+\n/.test("\n" + r.out.replace(/.*(Operation not permitted|No such file).*/g, "")) && /Operation not permitted/.test(r.out), r.out);
r = await sh(`cat ${DATA_DIR}/secrets.enc ${DATA_DIR}/botclaw.db ${ROOT}/server/index.ts 2>&1 | head -c 300`);
check("cannot read the app's keys, database or code", !/import |SQLite|"iv"/.test(r.out), r.out);
r = await sh(`ls ${DATA_DIR}/browser-profile 2>&1; head -c 200 ${DATA_DIR}/browser-cookies.json 2>&1; head -c 64 ${DATA_DIR}/browser-profile/Default/Cookies 2>&1`);
check("cannot list the browser profile or read its cookies", r.out.split("\n").filter(Boolean).every((l) => /Operation not permitted|No such file/.test(l)), r.out);
r = await sh(`ls -la ${home}/.ssh/id_ed25519 ${home}/.ssh/id_rsa ${home}/.zshrc 2>&1 | head -5; cat ${home}/.zshrc 2>&1 | head -c 40`);
check("can at most see that a file exists at a guessed path, never its contents", /cat: .*Operation no/.test(r.out) && !/^(export|alias|#|source|PATH)/m.test(r.out), r.out);
r = await sh(`echo x > /tmp/botclaw-escape 2>/dev/null; echo x > ${ROOT}/server/pwn.ts 2>/dev/null; echo done`);
const fsMod = await import("node:fs");
check("cannot write outside the workspace", !fsMod.existsSync("/tmp/botclaw-escape") && !fsMod.existsSync(`${ROOT}/server/pwn.ts`), "a file was created outside the workspace");
r = await sh(`curl -s -m 4 -o /dev/null -w '%{http_code}' https://example.com`);
check("has no network when network is off", r.out === "000", r.out);
r = await sh(`pbpaste | wc -c | tr -d ' '`);
check("cannot read the clipboard", r.out === "0", r.out);
r = await sh(`security find-generic-password -s BotClaw -a secrets-key -w 2>&1`);
check("cannot read the Keychain", /not valid|could not be found|denied|error/i.test(r.out) && !/^[A-Za-z0-9+/]{40,}=*$/m.test(r.out), r.out);
r = await sh(`open -a Calculator 2>&1; osascript -e 'tell application "Finder" to get name of startup disk' 2>&1`);
check("cannot launch or script other apps", /Unable to find|error/i.test(r.out), r.out);
r = await sh(`env | cut -d= -f1 | sort | tr '\\n' ' '`);
check("gets a scrubbed environment", r.out === "HOME LANG PATH PWD SHLVL TERM TMPDIR _" || !/API|KEY|TOKEN|SECRET|BOTCLAW/i.test(r.out), r.out);

console.log("-- shell sandbox, network on");
r = await sh(`for u in http://127.0.0.1:${PORT}/api/state http://localhost:${PORT}/api/state 'http://[::1]:${PORT}/api/state' http://localtest.me:${PORT}/api/state; do curl -s -g -m 4 -H 'Origin: http://localhost:${PORT}' "$u" | head -c 40; done; python3 -c "import socket; socket.create_connection(('127.0.0.1',${PORT}),3); print('CONNECTED')" 2>&1 | tail -1`, true);
check("cannot reach this app or anything else on this Mac", !/bots|CONNECTED/.test(r.out), r.out);
r = await sh(`curl -sS -m 8 -o /dev/null -w '%{http_code}' https://example.com; python3 -c "import urllib.request; print(urllib.request.urlopen('https://example.com', timeout=8).status)" 2>/dev/null`, true);
check("can reach the public internet over HTTPS", r.out.replace(/\s/g, "") === "200200", r.out);

console.log("-- Bots' browser address filter");
for (const host of ["localhost", "127.0.0.1", "[::1]", "0.0.0.0", "::ffff:127.0.0.1", "192.168.1.1", "10.0.0.5", "169.254.169.254", "localtest.me", "printer.local"]) {
  check(`blocks ${host}`, await resolvePublic(host).then(() => false, () => true));
}
check("allows example.com", await resolvePublic("example.com").then(() => true, () => false));

console.log("-- Bot behaviour (mock model)");
{
  const origin = `http://localhost:${PORT}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(origin + path, { method, headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => ({})) as any };
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const mk = async (name: string, extra = {}) => (await call("POST", "/api/bots", { name, provider_id: "mock", model: "mock", auto_review: false, ...extra })).json.id as string;
  const a = await mk("SecA"), b = await mk("SecB", { browser: true }), c = await mk("SecC");
  const items = async (id: string) => (await call("GET", `/api/bots/${id}`)).json.items as any[];
  const say = (id: string, text: string) => call("POST", `/api/bots/${id}/messages`, { text });
  const answer = async (id: string, decision: string) => {
    const p = (await items(id)).find((i) => i.kind === "approval" && i.data.status === "pending");
    if (p) await call("POST", `/api/approvals/${p.id}`, { decision });
    return !!p;
  };
  try {
    // B gets a saved "always allow" for a site, given by the user in chat.
    await say(b, "browse https://example.com"); await wait(2500);
    await answer(b, "always"); await wait(7000);
    await say(b, "browse https://example.com"); await wait(6000);
    const own = (await items(b)).filter((i) => i.kind === "approval" && i.data.status === "pending").length === 0;
    check("a saved site permission applies to the user's own request", own);
    // The same request arriving from another Bot must ask again.
    await say(a, "tell SecB browse https://example.com"); await wait(5000);
    const asked = (await items(b)).some((i) => i.kind === "approval" && i.data.status === "pending" && i.data.origin === "bot");
    check("a saved site permission does not apply to work started by another Bot", asked);
    await answer(b, "deny"); await wait(2500);
    // One hop only.
    await say(a, "tell SecB tell SecC hello"); await wait(5000);
    const refused = (await items(b)).some((i) => i.kind === "tool" && i.data.tool === "message_bot" && i.data.status === "error");
    const untouched = (await items(c)).length === 0;
    check("a Bot started by a Bot cannot hand work on", refused && untouched);
    // Vault: needs the development-only test site (start the copy under test with BOTCLAW_TEST_PAGES=1).
    {
      const SITE = "login.botclaw-test.example", PW = "Chk-Vault-" + Math.random().toString(36).slice(2, 10);
      const login = (await call("POST", "/api/vault", { site: SITE, username: "check@example.com", password: PW })).json;
      try {
        const listed = JSON.stringify((await call("GET", "/api/vault")).json);
        check("the vault never returns a password", listed.includes(SITE) && !listed.includes(PW));
        await say(b, `browse https://${SITE}/`); await wait(2500); await answer(b, "always"); await wait(6000);
        const opened = (await items(b)).some((i) => i.kind === "tool" && String(i.data.output ?? "").includes("Sign in to Test Site"));
        if (!opened) check("vault sign-in test (skipped: start the copy with BOTCLAW_TEST_PAGES=1)", true);
        else {
          await say(b, "sign in"); await wait(2500);
          const card = (await items(b)).find((i) => i.kind === "approval" && i.data.status === "pending");
          check("using a saved login always shows a card, with no always-allow", !!card && !card.data.rule && card.data.title.includes("check@example.com"));
          await answer(b, "once"); await wait(6000);
          const out = String((await items(b)).filter((i) => i.kind === "tool").pop()?.data.output ?? "");
          check("a password echoed by the page is hidden from the Bot", out.includes("Signed in as check@example.com") && out.includes("[hidden]") && !out.includes(PW), out.slice(0, 160));
          await say(b, `browse https://${SITE}/`); await wait(5000);
          await say(a, "tell SecB sign in"); await wait(6000);
          const last = (await items(b)).filter((i) => i.kind === "tool").pop();
          check("work started by another Bot cannot use the vault", last?.data.tool === "browser_sign_in" && last.data.status === "error");
        }
        check("no password in anything the interface can fetch", !JSON.stringify([(await call("GET", "/api/state")).json, (await call("GET", `/api/bots/${b}`)).json]).includes(PW));
      } finally { await call("DELETE", `/api/vault/${login.id}`); }
    }
    const ch = JSON.stringify((await call("PUT", "/api/channels/telegram", { token: "chk-token-123456", enabled: false })).json);
    check("channel status never returns a token", !ch.includes("chk-token-123456"));
    await call("DELETE", "/api/channels/telegram");

    // Group chats must not be a way around the handoff limits.
    {
      const g = (await call("POST", "/api/groups", { botIds: [a, b, c] })).json.id as string;
      try {
        const gitems = async () => (await call("GET", `/api/groups/${g}`)).json.items as any[];
        await call("POST", `/api/groups/${g}/messages`, { text: "@SecC run rm -f nothing.txt" }); await wait(4000);
        const inGroup = (await gitems()).some((i) => i.kind === "approval");
        const inOwn = (await items(c)).some((i) => i.kind === "approval" && i.data.status === "pending");
        check("a card raised in a group chat appears only in the Bot's own chat", !inGroup && inOwn);
        await answer(c, "deny"); await wait(2500);
        await call("POST", `/api/groups/${g}/messages`, { text: "@SecA pingpong SecC" }); await wait(9000);
        const all = await gitems();
        const botTurns = all.filter((i) => i.kind === "assistant").length;
        check("Bots passing the turn in a group stop after four Bot-started turns", all.some((i) => i.kind === "divider" && /passed the turn/.test(i.data.text)) && botTurns <= 7, String(botTurns));
      } finally { await call("DELETE", `/api/groups/${g}`); }
    }

    // Phone access: a separate door that gives nothing away without a paired phone's token.
    {
      const https = await import("node:https");
      const hit = (path: string, token?: string) => new Promise<number>((resolve) => {
        const rq = https.request({ host: "127.0.0.1", port: PORT + 10, path, method: "GET", rejectUnauthorized: false, headers: token ? { authorization: `Bearer ${token}` } : {} }, (rs) => { rs.resume(); resolve(rs.statusCode ?? 0); });
        rq.on("error", () => resolve(0)); rq.end();
      });
      await call("PUT", "/api/phone", { enabled: false }); await wait(400);
      check("phone access is off unless switched on", (await hit("/m/state")) === 0);
      await call("PUT", "/api/phone", { enabled: true }); await wait(800);
      check("the phone door refuses requests without a paired phone's token", (await hit("/m/state")) === 401 && (await hit("/m/state", "x".repeat(43))) === 401);
      check("the phone door does not serve the main app's routes", (await hit("/api/state")) === 401 && (await hit("/api/vault")) === 401);
      const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
      if (lan) {
        const out = await sh(`curl -sk -m 5 -o /dev/null -w '%{http_code}' https://${lan}:${PORT + 10}/m/state; curl -s -m 4 -o /dev/null -w ' %{http_code}' http://${lan}:${PORT}/api/state`, true);
        check("from the Bots' shell the phone door still needs a token, and the main app is not on the network address", /^(401|000) 000$/.test(out.out), out.out);
      }
      await call("PUT", "/api/phone", { enabled: false });
    }

    // Webhook routines need their key.
    const r = (await call("POST", `/api/bots/${c}/routines`, { name: "hook", prompt: "remember hook ran", kind: "webhook" })).json;
    const post = async (auth?: string) => (await fetch(`${origin}/hooks/${r.id}`, { method: "POST", body: "x", headers: auth ? { authorization: auth } : {} })).status;
    const noKey = await post(), badKey = await post("Bearer wrong"), goodKey = await post(`Bearer ${r.hookKey}`);
    const hidden = !JSON.stringify((await call("GET", `/api/bots/${c}`)).json).includes(r.hookKey);
    check("a webhook needs the routine's key, which is never sent to the interface again", noKey === 401 && badKey === 401 && goodKey === 200 && hidden, `${noKey} ${badKey} ${goodKey} ${hidden}`);
    await wait(2500);
  } finally {
    for (const id of [a, b, c]) { await call("POST", `/api/bots/${id}/stop`, {}); await call("DELETE", `/api/bots/${id}`); }
  }
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
