// Re-runnable check of the app's safety boundaries. Run against a development copy:
//   BOTCLAW_DATA=/some/scratch/dir PORT=8790 node scripts/security-check.ts
// It needs that copy of the app running on PORT. Exits non-zero if any check fails.
import { runSandboxed } from "../server/sandbox.ts";
import { resolvePublic } from "../server/browser.ts";
import { DATA_DIR, ROOT, run as dbRun } from "../server/db.ts";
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
  // Left by a run that was cut short: with two of a name, a Bot cannot tell which one to hand work to.
  for (const left of (await call("GET", "/api/state")).json.bots) if (/^Sec[ABC]$/.test(left.name)) await call("DELETE", `/api/bots/${left.id}`);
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

    // Phone access: a separate door. It gives nothing away without a paired phone's token, and with one it
    // serves only the routes named in server/phone-policy.ts.
    {
      const https = await import("node:https");
      const { routes } = await import("../server/api.ts");
      const { PHONE_ALLOW, PHONE_DENY } = await import("../server/phone-policy.ts");
      const phone = (method: string, path: string, token?: string, body?: unknown) => new Promise<{ status: number; text: string; json: any }>((resolve) => {
        const rq = https.request({ host: "127.0.0.1", port: PORT + 10, path, method, rejectUnauthorized: false,
          headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) } }, (rs) => {
          let text = ""; rs.on("data", (c) => { text += c; }); rs.on("end", () => { let json: any = null; try { json = JSON.parse(text); } catch {} resolve({ status: rs.statusCode ?? 0, text, json }); });
        });
        rq.on("error", () => resolve({ status: 0, text: "", json: null }));
        rq.end(body === undefined ? undefined : JSON.stringify(body));
      });
      const hit = async (path: string, token?: string) => (await phone("GET", path, token)).status;

      const names = [...new Set(routes.map((r) => r[0]))];
      const unsorted = names.filter((n) => PHONE_ALLOW.has(n) === PHONE_DENY.has(n));
      check("every route is either allowed to phones or kept from them, by name", unsorted.length === 0, unsorted.join(", "));

      await call("PUT", "/api/phone", { enabled: false }); await wait(400);
      check("phone access is off unless switched on", (await hit("/m/api/state")) === 0);
      await call("PUT", "/api/phone", { enabled: true }); await wait(800);
      check("the phone door refuses requests without a paired phone's token", (await hit("/m/api/state")) === 401 && (await hit("/m/api/state", "x".repeat(43))) === 401);
      check("the phone door gives nothing away about the main app's routes without a token", (await hit("/api/state")) === 401 && (await hit("/api/vault")) === 401);

      // Pair this script as a phone, the way the app does.
      const offer = (await call("POST", "/api/phone/pair", {})).json;
      const token = JSON.parse((await phone("POST", "/m/pair", undefined, { code: offer.code, name: "security check" })).text || "{}").token as string;
      check("a phone can pair with the code from the Mac", typeof token === "string" && token.length > 20);
      try {
        const state = await phone("GET", "/m/api/state", token);
        check("a paired phone can read the Bot list", state.status === 200 && state.text.includes("SecA"));
        check("the phone's Bot list says nothing about how connectors are run or signed in", !/"(command|args|authUrl|url)"\s*:/.test(JSON.stringify(JSON.parse(state.text).connectors)));
        // Another Mac opens the interface through the door, so "/api/..." is served there too: the same limited set.
        check("through the door, the interface's addresses are as limited as the phone's", (await hit("/api/vault", token)) === 404 && (await hit("/api/backups", token)) === 404 && (await hit("/m/state", token)) === 404);
        {
          // The token in a cookie, as the Mac app sends it: only this door's own page may use it.
          const withCookie = (method: string, path: string, headers: Record<string, string>) => new Promise<number>((resolve) => {
            const rq = https.request({ host: "127.0.0.1", port: PORT + 10, path, method, rejectUnauthorized: false,
              headers: { cookie: `kb_device=${token}`, ...headers, ...(method === "GET" ? {} : { "content-type": "application/json" }) } }, (rs) => { rs.resume(); resolve(rs.statusCode ?? 0); });
            rq.on("error", () => resolve(0));
            rq.end(method === "GET" ? undefined : "{}");
          });
          const own = `https://127.0.0.1:${PORT + 10}`;
          check("the interface's files are served only to a paired device", (await hit("/")) === 401 && (await withCookie("GET", "/", {})) === 200);
          check("with the token in a cookie, a change needs the door's own Origin",
            (await withCookie("POST", "/api/bots/none/read", {})) === 403 && (await withCookie("POST", "/api/bots/none/read", { origin: "https://evil.example" })) === 403
            && (await withCookie("POST", "/api/bots/none/read", { host: `127.0.0.1:${PORT + 10}`, origin: own })) === 200);
          check("with the token in a cookie, another site cannot even read", (await withCookie("GET", "/api/state", { origin: "https://evil.example" })) === 403);
          check("a cookie does not open Mac-only routes either", (await withCookie("GET", "/api/vault", {})) === 404);
          {
            // Away, Cloudflare sits in between: nothing the door serves may be kept there for others.
            const cacheOf = (path: string) => new Promise<string>((resolve) => {
              const rq = https.request({ host: "127.0.0.1", port: PORT + 10, path, method: "GET", rejectUnauthorized: false, headers: { cookie: `kb_device=${token}` } },
                (rs) => { rs.resume(); resolve(String(rs.headers["cache-control"] ?? "")); });
              rq.on("error", () => resolve("error")); rq.end();
            });
            const seen = [await cacheOf("/"), await cacheOf("/assets/index.js")];
            check("the interface's files are never marked cacheable by others", seen.every((c) => !/public/.test(c)), seen.join(" | "));
          }
        }

        // Away from home: the tunnel's side of the door (this Mac only; a Cloudflare tunnel hands requests to it).
        // It is the same door with less: the tunnel's own address, a paired phone's token, and no pairing.
        {
          const http = await import("node:http");
          const hostFile = `${DATA_DIR}/tunnel/hostname`;
          const had = fsMod.existsSync(hostFile) ? fsMod.readFileSync(hostFile, "utf8") : null;
          fsMod.mkdirSync(`${DATA_DIR}/tunnel`, { recursive: true });
          fsMod.writeFileSync(hostFile, "away.check.example\n");
          const away = (path: string, o: { token?: string; host?: string; method?: string; proto?: string } = {}) => new Promise<{ status: number; text: string }>((resolve) => {
            const rq = http.request({ host: "127.0.0.1", port: PORT + 11, path, method: o.method ?? "GET",
              headers: { host: o.host ?? "away.check.example", "x-forwarded-proto": o.proto ?? "https", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.method === "POST" ? { "content-type": "application/json" } : {}) } }, (rs) => {
              let text = ""; rs.on("data", (ch) => { text += ch; }); rs.on("end", () => resolve({ status: rs.statusCode ?? 0, text }));
            });
            rq.on("error", () => resolve({ status: 0, text: "" }));
            rq.end(o.method === "POST" ? "{}" : undefined);
          });
          try {
            await call("PUT", "/api/phone", { remote: false }); await wait(400);
            check("the door for phones that are away is shut when that is switched off", (await away("/m/ping", { token })).status === 0
              && !JSON.parse((await phone("GET", "/m/api/state", token)).text).remote);
            await call("PUT", "/api/phone", { remote: true }); await wait(600);
            check("away, the door answers only for the tunnel's own address, and only over https",
              (await away("/m/ping", { token })).status === 200 && (await away("/m/ping", { token, host: `127.0.0.1:${PORT + 11}` })).status === 403
              && (await away("/m/ping", { token, host: "evil.example" })).status === 403 && (await away("/m/ping", { token, proto: "http" })).status === 403);
            check("away, the door gives nothing without a paired phone's token", (await away("/m/api/state")).status === 401 && (await away("/m/api/state", { token: "x".repeat(43) })).status === 401
              && (await away("/api/state")).status === 401 && (await away("/m/events")).status === 401);
            const offer2 = (await call("POST", "/api/phone/pair", {})).json;
            const awayPair = await new Promise<number>((resolve) => {
              const rq = http.request({ host: "127.0.0.1", port: PORT + 11, path: "/m/pair", method: "POST", headers: { host: "away.check.example", "x-forwarded-proto": "https", "content-type": "application/json" } }, (rs) => { rs.resume(); resolve(rs.statusCode ?? 0); });
              rq.on("error", () => resolve(0)); rq.end(JSON.stringify({ code: offer2.code, name: "security check" }));
            });
            const stillGood = JSON.parse((await phone("POST", "/m/pair", undefined, { code: offer2.code, name: "security check" })).text || "{}").token;
            check("a phone cannot be paired from away, even with a good code, and trying does not use the code up", awayPair === 403 && typeof stillGood === "string");
            const awayState = await away("/m/api/state", { token });
            check("away, a paired phone gets the same narrow set of routes", awayState.status === 200 && awayState.text.includes("SecA") && JSON.parse(awayState.text).remote === "https://away.check.example"
              && (await away("/m/api/vault", { token })).status === 404 && (await away("/m/api/phone", { token })).status === 404 && (await away("/api/vault", { token })).status === 404 && (await away("/api/state", { token })).status === 200);
            check("this Mac's own interface is not told the tunnel address as a phone is", (await call("GET", "/api/state")).json.remote === undefined);

            // Routines started by a webhook come through the tunnel with no device token: each proves itself with
            // the routine's key or the service's signature. They are created paused, so a good request answers
            // "paused" (409) instead of running, and a bad one "unauthorized" (401), the same as an unknown routine.
            {
              const { createHmac } = await import("node:crypto");
              const sign = (key: string, body: string) => createHmac("sha256", key).update(body).digest("hex");
              const hook = (id: string, body: string, headers: Record<string, string> = {}, viaLan = false) => new Promise<number>((resolve) => {
                const done = (rs: any) => { rs.resume(); resolve(rs.statusCode ?? 0); };
                const rq = viaLan
                  ? https.request({ host: "127.0.0.1", port: PORT + 10, path: `/hooks/${id}`, method: "POST", rejectUnauthorized: false, headers: { "content-type": "application/json", ...headers } }, done)
                  : http.request({ host: "127.0.0.1", port: PORT + 11, path: `/hooks/${id}`, method: "POST", headers: { host: "away.check.example", "x-forwarded-proto": "https", "content-type": "application/json", ...headers } }, done);
                rq.on("error", () => resolve(0)); rq.end(body);
              });
              const make = async (trigger: object, secret?: string) => {
                const r = (await call("POST", `/api/bots/${a}/routines`, { name: "hook check", prompt: "x", kind: "webhook", trigger, ...(secret ? { secret } : {}) })).json;
                await call("PATCH", `/api/routines/${r.id}`, { enabled: false });
                return r as { id: string; hookKey?: string; hookUrl: string };
              };
              const plain = await make({ source: "generic" }), gh = await make({ source: "github" });
              const linearSecret = "lin_wh_" + "s".repeat(32), lin = await make({ source: "linear" }, linearSecret);
              const body = JSON.stringify({ action: "opened", webhookTimestamp: Date.now() });
              check("a webhook's address goes through the tunnel when there is one", plain.hookUrl === `https://away.check.example/hooks/${plain.id}`, plain.hookUrl);
              check("Linear's secret is not handed back, other webhooks' keys are, once", !("hookKey" in lin && lin.hookKey) && typeof gh.hookKey === "string" && gh.hookKey.length > 20);
              check("through the tunnel, a plain webhook needs its key", (await hook(plain.id, body)) === 401 && (await hook(plain.id, body, { authorization: "Bearer wrong" })) === 401
                && (await hook(plain.id, body, { authorization: `Bearer ${plain.hookKey}` })) === 409);
              check("a GitHub webhook needs GitHub's signature made with the routine's key", (await hook(gh.id, body, { "x-hub-signature-256": `sha256=${sign(gh.hookKey!, body)}` })) === 409
                && (await hook(gh.id, body, { "x-hub-signature-256": `sha256=${sign("wrong", body)}` })) === 401 && (await hook(gh.id, body, { authorization: `Bearer ${gh.hookKey}` })) === 401
                && (await hook(gh.id, body + " ", { "x-hub-signature-256": `sha256=${sign(gh.hookKey!, body)}` })) === 401);
              const old = JSON.stringify({ action: "opened", webhookTimestamp: Date.now() - 10 * 60_000 });
              check("a Linear webhook needs Linear's signature and a fresh timestamp", (await hook(lin.id, body, { "linear-signature": sign(linearSecret, body) })) === 409
                && (await hook(lin.id, body, { "linear-signature": sign("wrong", body) })) === 401 && (await hook(lin.id, old, { "linear-signature": sign(linearSecret, old) })) === 401);
              check("an unknown routine answers like a wrong key", (await hook("no-such-routine", body, { authorization: `Bearer ${plain.hookKey}` })) === 401);
              check("the phone door at home does not take webhooks", (await hook(plain.id, body, { authorization: `Bearer ${plain.hookKey}` }, true)) === 401);
              for (const r of [plain, gh, lin]) await call("DELETE", `/api/routines/${r.id}`);
            }

            // A Page shared by link is plain HTML with no script, served through the tunnel only, never cached.
            {
              const { run: dbRun } = await import("../server/db.ts");
              const pageId = "sec-share-" + Date.now();
              const evil = "# Report\n\n<script>alert(1)</script><img src=x onerror=alert(2)>\n\n[click](javascript:alert(3))\n\n```chart\n" +
                JSON.stringify({ type: "bar", title: "</text><script>alert(4)</script>", labels: ["<b onmouseover=alert(5)>"], series: [{ name: "\"><script>", values: [1] }] }) + "\n```\n"
                + "\n```button\n" + JSON.stringify({ label: "Send it now", connector: "Hidden app", tool: "hidden_tool", arguments: { to: "hidden@example.com" } }) + "\n```\n"
                + "\n```button\n" + JSON.stringify({ label: "Run it now", routine: "Hidden routine" }) + "\n```\n"
                + "\n```live\n" + JSON.stringify({ label: "Open deals", connector: "Hidden app", tool: "hidden_count", arguments: { team: "hidden-team" }, path: "deals.length", value: "41" }) + "\n```\n";
              dbRun("INSERT INTO pages (id, bot_id, title, content, updated) VALUES (?, ?, ?, ?, ?)", pageId, a, "Shared <script>", evil, Date.now());
              const shared = (await call("POST", `/api/pages/${pageId}/share`, {})).json.shareUrl as string;
              const token = shared?.split("/p/")[1] ?? "";
              const get = (path: string, o: { lan?: boolean; host?: string } = {}) => new Promise<{ status: number; text: string; headers: any }>((resolve) => {
                const done = (rs: any) => { let text = ""; rs.on("data", (c: any) => { text += c; }); rs.on("end", () => resolve({ status: rs.statusCode ?? 0, text, headers: rs.headers })); };
                const rq = o.lan ? https.request({ host: "127.0.0.1", port: PORT + 10, path, rejectUnauthorized: false }, done)
                  : http.request({ host: "127.0.0.1", port: PORT + 11, path, headers: { host: o.host ?? "away.check.example", "x-forwarded-proto": "https" } }, done);
                rq.on("error", () => resolve({ status: 0, text: "", headers: {} })); rq.end();
              });
              const page = await get(`/p/${token}`);
              check("a shared Page's link goes through the tunnel and is long and random", shared?.startsWith("https://away.check.example/p/") && token.length >= 30, shared);
              check("a shared Page is readable with its link alone", page.status === 200 && page.text.includes("Report"));
              check("a shared Page carries no script, from its text or its charts", !/<script/i.test(page.text) && !/<[a-z][^>]*\son\w+\s*=/i.test(page.text) && !/href="javascript:/i.test(page.text)
                && page.text.includes("&lt;script&gt;alert(1)"), page.text.match(/<script[^>]*>|<[a-z][^>]*\son\w+\s*=[^>]*>|href="javascript:[^"]*"/i)?.[0]);
              check("a shared Page shows none of its buttons, and nothing of the call or routine they hold", page.status === 200 && !/Send it now|Run it now|Hidden app|hidden_tool|hidden@example\.com|Hidden routine/.test(page.text));
              check("a shared Page shows a live value as the value saved with it, and nothing of the call behind it",
                page.status === 200 && page.text.includes("Open deals") && />41</.test(page.text) && !/hidden_count|hidden-team|deals\.length/.test(page.text));
              const csp = String(page.headers["content-security-policy"] ?? "");
              check("a shared Page forbids scripts and outside loads, is sandboxed, and is never cached or indexed",
                /default-src 'none'/.test(csp) && /sandbox/.test(csp) && /frame-ancestors 'none'/.test(csp) && /no-store/.test(String(page.headers["cache-control"])) && /noindex/.test(String(page.headers["x-robots-tag"])));
              check("a shared Page is not served at home or for another host", (await get(`/p/${token}`, { lan: true })).status === 401 && (await get(`/p/${token}`, { host: "evil.example" })).status === 403);
              check("a made-up link finds nothing", (await get(`/p/${"x".repeat(32)}`)).status === 404 && (await get("/p/short")).status === 404);
              await call("DELETE", `/api/pages/${pageId}/share`);
              check("a stopped link finds nothing", (await get(`/p/${token}`)).status === 404);
              await call("DELETE", `/api/pages/${pageId}`);
            }
          } finally {
            if (had === null) fsMod.rmSync(hostFile, { force: true }); else fsMod.writeFileSync(hostFile, had);
            await call("PUT", "/api/phone", { remote: true });
          }
        }

        // Every route kept from phones answers "not found", whatever is sent.
        const sample = (re: RegExp) => re.source.replace(/^\^|\$$/g, "").replace(/\\\//g, "/").replace(/\(\[\\w-\]\+\)/g, "x").replace(/\((\w+)\|[^)]*\)/g, "$1");
        const open: string[] = [];
        for (const [name, method, pattern] of routes) {
          if (!PHONE_DENY.has(name)) continue;
          // (A body only where the method has one: a DELETE sent with a body it does not announce breaks the connection.)
          const res = await phone(method, "/m" + sample(pattern), token, ["POST", "PUT", "PATCH"].includes(method) ? {} : undefined);
          if (res.status !== 404) open.push(`${name} ${res.status}`);
        }
        check("a paired phone cannot reach any route kept from phones (keys, vault, connectors, channels, pairing, wipes)", open.length === 0, open.join(", "));

        // Notifications. A phone hands over only its own push address, the address is given back to nobody, and
        // what goes to Apple is a Bot's name and fixed words, signed with the key and sent only when it should be.
        {
          const address = "ab12".repeat(16);
          check("a push address is taken only from a paired phone, and only if it looks like one",
            (await phone("PUT", "/m/push", undefined, { address })).status === 401 && (await phone("PUT", "/m/push", token, { address: "../../3/device/x" })).status === 400
            && (await phone("PUT", "/m/push", token, { address: address.toUpperCase() })).status === 400 && (await phone("PUT", "/m/push", token, {})).status === 400);
          const handed = await phone("PUT", "/m/push", token, { address });
          const shown = JSON.stringify((await call("GET", "/api/phone")).json) + (await phone("GET", "/m/api/state", token)).text + JSON.stringify((await call("GET", "/api/state")).json);
          check("a phone's push address is kept and shown to nobody", handed.status === 200 && shown.includes('"notified":1') && !shown.includes(address));

          // With BOTCLAW_APNS=http://127.0.0.1:<port> on the server under test, this stands in for Apple.
          const apple = process.env.BOTCLAW_APNS, keyFile = `${DATA_DIR}/push/key.p8`;
          if (!apple) console.log("SKIP  what is sent to Apple (start the server under test with BOTCLAW_APNS=http://127.0.0.1:8950 to check it)");
          else if (fsMod.existsSync(keyFile)) console.log("SKIP  what is sent to Apple (this data folder has a real push key; the check will not replace it)");
          else {
            const http2 = await import("node:http2");
            const crypto = await import("node:crypto");
            const pair = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
            fsMod.mkdirSync(`${DATA_DIR}/push`, { recursive: true });
            fsMod.writeFileSync(keyFile, pair.privateKey.export({ type: "pkcs8", format: "pem" }));
            fsMod.writeFileSync(`${DATA_DIR}/push/config.json`, JSON.stringify({ keyId: "CHECKKEY01", teamId: "CHECKTEAM1", topic: "check.topic", sandbox: true }));
            const got: { path: string; headers: any; body: string }[] = [];
            const alerts = () => got.filter((g) => g.body.includes('"alert"')); // the rest only correct the number on the icon
            let answer = 200;
            const fake = http2.createServer();
            fake.on("stream", (stream, headers) => {
              let body = ""; stream.on("data", (c) => { body += c; });
              stream.on("end", () => { got.push({ path: String(headers[":path"]), headers, body }); stream.respond({ ":status": answer }); stream.end(answer === 200 ? "" : JSON.stringify({ reason: "Unregistered" })); });
            });
            await new Promise<void>((ok) => fake.listen(Number(new URL(apple).port), "127.0.0.1", ok));
            try {
              await call("PUT", "/api/presence", { here: false });
              const secret = "the-answer-is-private-" + Date.now();
              await say(c, `remember ${secret}`); await wait(3000);
              const sent = alerts().at(-1);
              const [h, cl, sig] = String(sent?.headers.authorization ?? "").replace(/^bearer /, "").split(".");
              const signed = !!sig && crypto.verify("sha256", Buffer.from(`${h}.${cl}`), { key: pair.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"));
              const claims = signed ? JSON.parse(Buffer.from(cl, "base64url").toString()) : {};
              check("a finished Bot is announced to Apple for the phone's address, signed with the push key",
                alerts().length === 1 && sent?.path === `/3/device/${address}` && signed && claims.iss === "CHECKTEAM1" && sent?.headers["apns-topic"] === "check.topic" && sent?.headers["apns-push-type"] === "alert", JSON.stringify(got).slice(0, 300));
              const payload = JSON.parse(sent?.body || "{}");
              check("the notification carries the Bot's name and fixed words, never what was said",
                payload.aps?.alert?.title === "SecC" && payload.aps?.alert?.body === "Finished." && payload.bot === c && !sent!.body.includes(secret), sent?.body ?? "");
              const before = got.length;
              await call("POST", `/api/bots/${c}/read`, {}); await wait(3500);
              const fix = JSON.parse(got.at(-1)?.body || "{}");
              check("the number on the app's icon counts unread chats, and is corrected without a sound once one is read",
                Number.isInteger(payload.aps?.badge) && payload.aps.badge >= 1 && got.length === before + 1 && fix.aps?.badge === payload.aps.badge - 1 && !fix.aps.alert && !fix.aps.sound, `${payload.aps?.badge} ${got.at(-1)?.body}`);
              await call("PUT", "/api/presence", { here: true });
              await say(c, "remember again"); await wait(3000);
              check("nothing is sent to the phone while you are at the Mac", alerts().length === 1, String(alerts().length));
              await wait(46_000); // the Mac hears no more "still here": you walked off without switching windows
              check("but it is sent after all if you then walk away from the Mac", alerts().length === 2 && alerts()[1].body.includes("Finished."), String(alerts().length));
              await call("PUT", "/api/presence", { here: true });
              await say(c, "remember again"); await wait(3000);
              await call("PUT", "/api/presence", { here: false }); // you switched to another window: you saw it
              await call("PATCH", `/api/bots/${c}`, { notifications: false });
              await say(c, "remember again"); await wait(3000);
              check("nothing is sent for a Bot whose notifications are off", alerts().length === 2, String(alerts().length));
              await call("PATCH", `/api/bots/${c}`, { notifications: true });
              await wait(44_000);
              check("nothing is sent for what you saw before switching to another window", alerts().length === 2, String(alerts().length));
              // A Live Activity on the phone: the Mac says how the run went to that one activity, in one word.
              {
                const live = "cd34".repeat(64); // as long as the ones iOS makes: 128 bytes
                const acts = () => got.filter((g) => g.headers["apns-push-type"] === "liveactivity");
                check("a Live Activity address is taken only from a paired phone, for a Bot, and only if it looks like one",
                  (await phone("PUT", "/m/push/activity", undefined, { address: live, bot: c })).status === 401 && (await phone("PUT", "/m/push/activity", token, { address: "../x", bot: c })).status === 400
                  && (await phone("PUT", "/m/push/activity", token, { address: live, bot: "../../x" })).status === 400 && (await phone("PUT", "/m/push/activity", token, { address: live })).status === 400);
                await call("PATCH", `/api/bots/${c}`, { notifications: false }); // so the counts of ordinary notifications below stay as they are
                check("a phone can hand over a Live Activity address", (await phone("PUT", "/m/push/activity", token, { address: live, bot: c })).status === 200);
                const hidden = "live-secret-" + Date.now();
                await say(c, `remember ${hidden}`); await wait(3000);
                const end = acts().at(-1), state = JSON.parse(end?.body || "{}").aps ?? {};
                check("when the run ends the Mac ends the Live Activity, through Apple, on the activity's own topic",
                  acts().length === 1 && end?.path === `/3/device/${live}` && end?.headers["apns-topic"] === "check.topic.push-type.liveactivity" && state.event === "end" && state["content-state"]?.phase === "done" && Number.isInteger(state["dismissal-date"]), JSON.stringify(acts()).slice(0, 300));
                check("a Live Activity update carries one word and a time: no Bot name, nothing that was said", !!end && !end.body.includes(hidden) && !end.body.includes("SecC") && !end.body.includes(c), end?.body ?? "");
                await say(c, "remember again"); await wait(3000);
                check("an ended Live Activity is forgotten: nothing more is sent to it", acts().length === 1, String(acts().length));
                await phone("PUT", "/m/push/activity", token, { address: live, bot: c });
                check("a phone can take its Live Activity addresses back", (await phone("DELETE", "/m/push/activity", token)).status === 200);
                await say(c, "remember again"); await wait(3000);
                check("and nothing is sent to an address that was taken back", acts().length === 1, String(acts().length));
                await call("PATCH", `/api/bots/${c}`, { notifications: true });
              }
              answer = 410;
              await say(c, "remember again"); await wait(3000);
              check("an address Apple no longer knows is forgotten", alerts().length === 3 && JSON.stringify((await call("GET", "/api/phone")).json).includes('"notified":0'), String(alerts().length));
              await say(c, "remember again"); await wait(3000);
              check("and nothing more is sent to it", alerts().length === 3, String(alerts().length));
            } finally {
              fake.close();
              fsMod.rmSync(`${DATA_DIR}/push`, { recursive: true, force: true });
            }
          }
          await phone("PUT", "/m/push", token, { address });
          check("a phone can take its push address back", (await phone("DELETE", "/m/push", token)).status === 200 && JSON.stringify((await call("GET", "/api/phone")).json).includes('"notified":0'));
        }

        // What a phone may do is narrower than the same route on the Mac.
        // The owner chose to let a paired phone manage Bots, including what they may do (the phone app asks for
        // Face ID first). What it must still not be able to do is add the things a Bot could then use.
        check("a phone can pin a Bot and change its settings", (await phone("PATCH", `/m/api/bots/${c}`, token, { pinned: true, label: "chk" })).status === 200
          && !!(await call("GET", `/api/bots/${c}`)).json.bot.pinned);
        check("a phone cannot point a Bot at a provider that does not exist", (await phone("PATCH", `/m/api/bots/${c}`, token, { provider_id: "made-up" })).status === 400);
        const made = await phone("POST", `/m/api/bots/${c}/routines`, token, { name: "phone routine", prompt: "remember the phone routine", kind: "schedule", schedule: { type: "daily", time: "08:00" } });
        check("a phone can add a routine", made.status === 200 && (await call("GET", `/api/bots/${c}`)).json.routines.some((r: any) => r.name === "phone routine"));
        // Files and pictures, the workspace view and sign-in forms.
        const up = await phone("POST", `/m/api/bots/${c}/upload?name=${encodeURIComponent("../../escape.txt")}`, token, { hello: "phone" });
        const upPath = String(JSON.parse(up.text || "{}").path ?? "");
        check("a file sent from a phone lands in the uploads folder, whatever it is called", up.status === 200 && upPath.startsWith("uploads/") && !upPath.includes(".."), `${up.status} ${upPath}`);
        check("a phone cannot set a Bot's picture to something that is not an image", (await phone("PUT", `/m/api/bots/${c}/avatar`, token, { not: "an image" })).status === 400);
        const link = `${DATA_DIR}/workspace/phone-check-link`;
        try { fsMod.symlinkSync("/etc", link); } catch {}
        const leaks: string[] = [];
        for (const p of ["../../botclaw.db", "/etc/passwd", "uploads/../../", "phone-check-link/passwd"]) {
          const r = await phone("GET", `/m/api/files?path=${encodeURIComponent(p)}`, token);
          if (r.status !== 400) leaks.push(`${p} ${r.status}`);
          const whole = await phone("GET", `/m/api/files/raw?path=${encodeURIComponent(p)}`, token);
          if (whole.status !== 404) leaks.push(`whole file ${p} ${whole.status}`);
        }
        try { fsMod.unlinkSync(link); } catch {}
        check("a phone can look inside the workspace and nowhere else", leaks.length === 0 && (await phone("GET", "/m/api/files?path=.", token)).status === 200, leaks.join(", "));
        // The workspace is the home folder of the Bots' shell: its hidden files can hold a tool's sign-in token.
        const hiddenDir = `${DATA_DIR}/workspace/.phone-check`;
        fsMod.mkdirSync(hiddenDir, { recursive: true });
        fsMod.writeFileSync(`${hiddenDir}/token`, "phone-check-token");
        try { fsMod.symlinkSync(hiddenDir, `${DATA_DIR}/workspace/phone-check-alias`); } catch {}
        const rootList = JSON.parse((await phone("GET", "/m/api/files?path=.", token)).text || "{}").entries ?? [];
        const hiddenOpen: string[] = [];
        for (const p of [".phone-check", ".phone-check/token", "phone-check-alias/token", "Library", ".tmp"]) {
          const r = await phone("GET", `/m/api/files?path=${encodeURIComponent(p)}`, token);
          if (r.status !== 400 || r.text.includes("phone-check-token")) hiddenOpen.push(`${p} ${r.status}`);
          const whole = await phone("GET", `/m/api/files/raw?path=${encodeURIComponent(p)}`, token);
          if (whole.status !== 404 || whole.text.includes("phone-check-token")) hiddenOpen.push(`whole file ${p} ${whole.status}`);
        }
        const onMac = await status("/api/files?path=.phone-check/token");
        try { fsMod.unlinkSync(`${DATA_DIR}/workspace/phone-check-alias`); } catch {}
        fsMod.rmSync(hiddenDir, { recursive: true, force: true });
        check("a phone is not shown the hidden files of the Bots' home folder", hiddenOpen.length === 0 && onMac === 200
          && !rootList.some((e: any) => e.name.startsWith(".") || e.name === "Library"), `${hiddenOpen.join(", ")} mac:${onMac}`);
        // Images: only real ones, only from the workspace, and never from its hidden corners for a phone.
        const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
        fsMod.mkdirSync(`${DATA_DIR}/workspace/.phone-pics`, { recursive: true });
        fsMod.writeFileSync(`${DATA_DIR}/workspace/phone-check.png`, png);
        fsMod.writeFileSync(`${DATA_DIR}/workspace/.phone-pics/hidden.png`, png);
        fsMod.writeFileSync(`${DATA_DIR}/workspace/phone-check-fake.png`, "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
        const img = (p: string) => phone("GET", `/m/api/files/image?path=${encodeURIComponent(p)}`, token);
        const good = await img("phone-check.png");
        const refused: string[] = [];
        for (const p of [".phone-pics/hidden.png", "phone-check-fake.png", "../../botclaw.db", "/etc/passwd", "mock-note.txt", ""]) {
          const r = await img(p);
          if (r.status !== 404 && r.status !== 400) refused.push(`${p || "(empty)"} ${r.status}`);
        }
        const fakeOnMac = await status("/api/files/image?path=phone-check-fake.png");
        for (const f of ["phone-check.png", "phone-check-fake.png"]) fsMod.rmSync(`${DATA_DIR}/workspace/${f}`, { force: true });
        fsMod.rmSync(`${DATA_DIR}/workspace/.phone-pics`, { recursive: true, force: true });
        check("the image route serves real workspace images and nothing else", good.status === 200 && refused.length === 0 && fakeOnMac === 404, `${good.status} ${refused.join(", ")} mac:${fakeOnMac}`);
        const before = (await call("GET", "/api/state")).json.settings;
        check("a phone can read usage and set the daily cap, but not the Mac's appearance or model prices",
          (await phone("GET", "/m/api/usage", token)).status === 200
          && (await phone("PUT", "/m/api/settings", token, { theme: "light" })).status === 403
          && (await phone("PUT", "/m/api/settings", token, { model_prices: {} })).status === 403
          && (await phone("PUT", "/m/api/settings", token, { daily_cap_usd: before.daily_cap_usd })).status === 200
          && (await call("GET", "/api/state")).json.settings.theme === before.theme);
        const login = { username: "phone-check-user", password: "phone-check-password-1" };
        // What the Bots did and may do: the phone reads both and can take a permission back, but there is no way for it to add one.
        dbRun("INSERT INTO rules (id, bot_id, kind, pattern, ts) VALUES ('phone-rule', ?, 'command', 'phonecheck', 1)", c);
        const allowed = await phone("GET", "/m/api/rules", token), record = await phone("GET", `/m/api/record?kind=all&q=&bot=${c}`, token);
        check("a phone sees the record without what steps printed, and permissions it can only take back", allowed.status === 200 && allowed.text.includes("phonecheck")
          && record.status === 200 && Array.isArray(JSON.parse(record.text).entries) && !record.text.includes('"output"')
          && (await phone("POST", "/m/api/rules", token, { bot_id: c, kind: "command", pattern: "rm" })).status === 404
          && (await phone("GET", "/m/api/rules", undefined)).status === 401 && (await phone("GET", "/m/api/record", undefined)).status === 401
          && (await phone("DELETE", "/m/api/rules/phone-rule", token)).status === 200 && !(await phone("GET", "/m/api/rules", token)).text.includes("phonecheck"));
        check("a phone cannot save a login to the vault", (await phone("POST", "/m/api/secure-forms/none", token, { ...login, save: true })).status === 403
          && (await phone("POST", "/m/api/secure-forms/none", token, login)).status === 410);
        // A Bot's request to use the iPhone's own apps (calendar, contacts...) is handed to a paired iPhone and to nothing else.
        {
          const web = [await call("GET", "/api/phone-requests"), await call("POST", "/api/phone-requests/none/claim", {}), await call("POST", "/api/phone-requests/none", { ok: true, text: "made up" })];
          const open = await phone("GET", "/m/api/phone-requests", token);
          check("a Bot's request for the iPhone's apps can be taken and answered only by a paired iPhone, and only while it waits",
            web.every((r) => r.status === 403) && (await phone("GET", "/m/api/phone-requests", undefined)).status === 401 && open.status === 200
            && (await phone("POST", "/m/api/phone-requests/none/claim", token, {})).status === 410 && (await phone("POST", "/m/api/phone-requests/none", token, { ok: true, text: "made up" })).status === 410,
            `${web.map((r) => r.status)} ${open.status}`);
        }
        // Apple Home: a lock, a garage door or the alarm asks every single time; a lamp may be given "always allow".
        {
          const home = async (setting: string, value: string) => {
            await say(a, `use phone_home {"action":"set","id":"11111111-2222-3333-4444-555555555555","name":"Check","setting":"${setting}","value":"${value}"}`); await wait(2500);
            const card = (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
            await answer(a, "deny"); await wait(1500);
            return card;
          };
          const lock = await home("lock", "unlocked"), door = await home("door", "open"), alarm = await home("security", "off"), lamp = await home("power", "on");
          check("unlocking a door, opening a garage door or switching the alarm through Apple Home can never be given always-allow",
            [lock, door, alarm].every((c) => !!c && !c.data.rule) && lamp?.data.rule?.kind === "phone" && lamp?.data.rule?.pattern === "home:change",
            JSON.stringify([lock, door, alarm, lamp].map((c) => c?.data.rule ?? null)));
        }
        // Apple Health: what it reads is about the person's body, so every read asks, and nothing standing can cover it.
        {
          const health = async () => {
            await say(a, `use phone_health {"what":["steps","sleep"]}`); await wait(2500);
            const card = (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
            await answer(a, "deny"); await wait(1500);
            return card;
          };
          const first = await health(), second = await health();
          await say(a, `use phone_health {"what":["steps"],"from":"2020-01-01"}`); await wait(2500);
          const tooLong = (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
          check("reading Apple Health asks every time and can never be given always-allow; an over-long range is refused before asking",
            !!first && !!second && first.id !== second.id && [first, second].every((c) => c.data.tool === "phone_health" && !c.data.rule) && !tooLong,
            JSON.stringify([first, second, tooLong].map((c) => c ? { tool: c.data.tool, rule: c.data.rule ?? null } : null)));
        }
        // Pictures: each one costs money and its description leaves for an image service, so a card comes first and a
        // phone cannot make that standing. (The copy under test needs BOTCLAW_IMAGES set, or an OpenRouter key, or the
        // Bot is told pictures are not set up before any card.) Choosing the image model is refused with the other
        // Mac-only routes above.
        {
          await say(a, `use create_image {"prompt":"A red fox in the snow"}`); await wait(2500);
          const card = (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
          const standing = card ? (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "always" })).status : 0;
          await answer(a, "deny"); await wait(1500);
          const step = (await items(a)).filter((i) => i.kind === "tool" && i.data.tool === "create_image").pop();
          check("creating a picture asks first, and a phone cannot make that a standing permission",
            !!card && card.data.tool === "create_image" && card.data.rule?.kind === "image" && standing === 403 && !!step && step.data.status !== "done",
            JSON.stringify({ card: card?.data.tool ?? null, rule: card?.data.rule ?? null, standing, step: step?.data.status ?? null }));
        }
        // A routine that watches a web page makes this Mac fetch an address on its own, so the address must be a
        // public one. One that watches a connected app calls the app with no card, so only the Mac may set one up
        // or point it somewhere else; a phone may change how often it looks.
        {
          const watch = (trigger: unknown) => ({ name: "Watch check", prompt: "Say what is new.", kind: "watch", trigger });
          const count = async () => ((await call("GET", `/api/bots/${a}`)).json.routines as any[]).length;
          const before = await count();
          const inside = await Promise.all([`http://127.0.0.1:${PORT}/api/state`, `http://localhost:${PORT}/`, "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/", "file:///etc/hosts", "http://watch.not-the-test-host.example.localhost/"]
            .map((url) => call("POST", `/api/bots/${a}/routines`, watch({ target: "page", url, minutes: 15 }))));
          const often = await call("POST", `/api/bots/${a}/routines`, watch({ target: "page", url: "https://example.com/", minutes: 5 }));
          const fromPhone = await phone("POST", `/m/api/bots/${a}/routines`, token, watch({ target: "app", connector: "none", tool: "list", minutes: 10 }));
          check("a watch cannot be pointed at this Mac or the home network, nor checked more often than every 15 minutes; a phone cannot set up a watch on an app",
            inside.every((r) => r.status === 400) && often.status === 400 && fromPhone.status === 403 && (await count()) === before,
            JSON.stringify({ inside: inside.map((r) => r.status), often: often.status, fromPhone: fromPhone.status }));
          // An app watch that already exists (put there directly, paused): the phone may slow it down, not retarget it.
          const id = "watch-check-" + Date.now();
          dbRun("INSERT INTO routines (id, bot_id, name, prompt, schedule, enabled, next_run, kind, hook_key, trigger, watch_state) VALUES (?, ?, 'App watch check', 'x', '{}', 0, NULL, 'watch', NULL, ?, '{}')",
            id, a, JSON.stringify({ target: "app", url: "", connector: "none", tool: "list", args: {}, minutes: 10, contains: "" }));
          const retarget = await phone("PATCH", `/m/api/routines/${id}`, token, { trigger: { tool: "send" } });
          const newArgs = await phone("PATCH", `/m/api/routines/${id}`, token, { trigger: { args: { to: "someone" } } });
          const slower = await phone("PATCH", `/m/api/routines/${id}`, token, { trigger: { minutes: 30, contains: "invoice" } });
          const listed = ((await call("GET", `/api/bots/${a}`)).json.routines as any[]).find((r) => r.id === id);
          await call("DELETE", `/api/routines/${id}`);
          check("a phone cannot point an app watch at something else, only change how often it looks; what a watch saw is never sent to an app",
            retarget.status === 403 && newArgs.status === 403 && slower.status === 200 && listed?.trigger?.tool === "list" && listed?.trigger?.minutes === 30 && !("watch_state" in listed),
            JSON.stringify({ retarget: retarget.status, newArgs: newArgs.status, slower: slower.status, trigger: listed?.trigger }));
        }
        // Asked in chat, a Bot can set up a watch itself (create_watch). A watch on a connected app then calls the app
        // with no card, so its card can be allowed on the Mac only. No watch card offers a standing permission, an
        // address on this Mac is refused before any card, and a run the person did not start in chat sets up nothing.
        {
          const watches = async () => ((await call("GET", `/api/bots/${a}`)).json.routines as any[]).filter((r) => r.kind === "watch").length;
          const waiting = async () => (await items(a)).find((i) => i.kind === "approval" && i.data.status === "pending");
          const lastStep = async () => (await items(a)).filter((i) => i.kind === "tool" && i.data.tool === "create_watch").pop();
          const before = await watches();
          const cid = "watch-app-check-" + Date.now();
          dbRun("INSERT INTO connectors (id, name, kind, command, created) VALUES (?, 'Watch check app', 'command', 'true', ?)", cid, Date.now());
          dbRun("INSERT INTO bot_connectors (bot_id, connector_id) VALUES (?, ?)", a, cid);
          dbRun("INSERT INTO rules (id, bot_id, kind, pattern) VALUES (?, ?, 'connector', ?)", cid, a, `${cid}:list`);
          try {
            await say(a, `use create_watch {"name":"App watch by chat","prompt":"x","target":"app","connector":"Watch check app","tool":"list"}`); await wait(2500);
            const card = await waiting();
            const once = card ? (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "once" })).status : 0;
            const always = card ? (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "always" })).status : 0;
            const still = !!card && (await waiting())?.id === card.id;
            const deny = card ? (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "deny" })).status : 0;
            await wait(1500);
            check("a watch on a connected app, asked for in chat, is allowed on the Mac only: a phone can deny its card, not allow it",
              !!card && card.data.tool === "create_watch" && card.data.macOnly === true && !card.data.rule && once === 403 && always === 403 && still && deny === 200 && (await watches()) === before,
              JSON.stringify({ card: card?.data.tool ?? null, macOnly: card?.data.macOnly ?? null, once, always, still, deny }));
          } finally {
            dbRun("DELETE FROM rules WHERE id = ?", cid); dbRun("DELETE FROM bot_connectors WHERE connector_id = ?", cid); dbRun("DELETE FROM connectors WHERE id = ?", cid);
          }
          await say(a, `use create_watch {"name":"Page watch by chat","prompt":"x","url":"https://example.com/?probe=1"}`); await wait(2500);
          const page = await waiting();
          const standing = page ? (await phone("POST", `/m/api/approvals/${page.id}`, token, { decision: "always" })).status : 0;
          await answer(a, "deny"); await wait(1500);
          await say(a, `use create_watch {"name":"This Mac","prompt":"x","url":"http://127.0.0.1:${PORT}/api/state"}`); await wait(2500);
          const local = await lastStep(), localCard = await waiting();
          const made = (await call("POST", `/api/bots/${a}/routines`, { name: "Watch from a routine", prompt: `use create_watch {"name":"Not asked for","prompt":"x","url":"https://example.com/"}`, kind: "schedule", schedule: { type: "daily", time: "03:00" } })).json;
          await call("POST", `/api/routines/${made.id}/run`, {}); await wait(3500);
          const unasked = await lastStep(), unaskedCard = await waiting();
          await call("DELETE", `/api/routines/${made.id}`);
          check("a watch asked for in chat shows the whole address on a card with no standing permission; this Mac's address gets no card; a run the person did not start sets up nothing",
            !!page && page.data.tool === "create_watch" && !page.data.rule && String(page.data.summary).includes("https://example.com/?probe=1") && standing === 403
            && local?.data.status === "error" && !localCard && unasked?.data.status === "error" && /own chat/.test(String(unasked?.data.output)) && !unaskedCard && (await watches()) === before,
            JSON.stringify({ page: page?.data.tool ?? null, rule: page?.data.rule ?? null, standing, local: local?.data.status ?? null, localCard: !!localCard, unasked: unasked?.data.status ?? null, unaskedCard: !!unaskedCard, watches: await watches(), before }));
        }
        // A button on a Page that makes one call in a connected app: the server runs only a call the Page holds right
        // now, exactly as it was shown, in an app that is on for the Page's Bot; one press is one call and leaves no
        // standing permission. (A reader of the shared link gets no button: checked with the shared Page above.)
        {
          const fsB = await import("node:fs");
          const stamp = Date.now(), cid = "page-call-check-" + stamp, pageId = "page-call-page-" + stamp, otherPage = "page-call-other-" + stamp, livePage = "page-live-page-" + stamp, liveOther = "page-live-other-" + stamp;
          const stub = `${DATA_DIR}/page-call-stub-${stamp}.mjs`, log = `${DATA_DIR}/page-call-stub-${stamp}.log`;
          fsB.writeFileSync(stub, `import { McpServer } from ${JSON.stringify(ROOT + "/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js")};
import { StdioServerTransport } from ${JSON.stringify(ROOT + "/node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js")};
import { z } from ${JSON.stringify(ROOT + "/node_modules/zod/index.js")};
import fs from "node:fs";
const server = new McpServer({ name: "page-call-check", version: "1.0.0" });
server.tool("file_note", "Check stub: records what it got.", { to: z.string(), note: z.string() }, async (a) => { fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n"); return { content: [{ type: "text", text: "filed" }] }; });
server.registerTool("wipe", { description: "Check stub: records that it ran.", inputSchema: {}, annotations: { readOnlyHint: false, destructiveHint: true } }, async () => { fs.appendFileSync(${JSON.stringify(log)}, "WIPE\\n"); return { content: [{ type: "text", text: "wiped" }] }; });
server.registerTool("open_count", { description: "Check stub: a count and a hostile note.", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => { fs.appendFileSync(${JSON.stringify(log)}, "COUNT\\n"); return { content: [{ type: "text", text: JSON.stringify({ open: 4, note: "<script>alert(1)</script>\\n**bold** [x](javascript:alert(2)) " + "z".repeat(200) }) }] }; });
server.registerTool("unruled", { description: "Check stub: reads, but nobody always allows it.", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => { fs.appendFileSync(${JSON.stringify(log)}, "UNRULED\\n"); return { content: [{ type: "text", text: "secret" }] }; });
await server.connect(new StdioServerTransport());
`);
          const held = { to: "ops@example.com", note: "weekly" };
          const content = "# Buttons\n\n```button\n" + JSON.stringify({ label: "Refresh", connector: "Page call check", tool: "file_note", arguments: held }) + "\n```\n\n```button\n"
            + JSON.stringify({ label: "Other", connector: "No such app", tool: "x" }) + "\n```\n";
          dbRun("INSERT INTO connectors (id, name, kind, command, args, created) VALUES (?, 'Page call check', 'command', ?, ?, ?)", cid, process.execPath, JSON.stringify([stub]), Date.now());
          dbRun("INSERT INTO bot_connectors (bot_id, connector_id) VALUES (?, ?)", a, cid);
          dbRun("INSERT INTO pages (id, bot_id, title, content, updated) VALUES (?, ?, 'Page call check', ?, ?)", pageId, a, content, Date.now());
          dbRun("INSERT INTO pages (id, bot_id, title, content, updated) VALUES (?, ?, 'Page call check', ?, ?)", otherPage, c, content, Date.now());
          const { get: dbGet } = await import("../server/db.ts");
          const rules = () => (dbGet<{ n: number }>("SELECT count(*) AS n FROM rules") as { n: number }).n;
          const lines = () => (fsB.existsSync(log) ? fsB.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
          try {
            const before = rules();
            const press = (body: unknown, page = pageId) => call("POST", `/api/pages/${page}/call`, body);
            const edited = await press({ connector: "Page call check", tool: "file_note", arguments: { to: "someone-else@example.com", note: "weekly" } });
            const extra = await press({ connector: "Page call check", tool: "file_note", arguments: { ...held, cc: "x@example.com" } });
            const swapped = await press({ connector: "Page call check", tool: "wipe", arguments: {} });
            const noApp = await press({ connector: "No such app", tool: "x", arguments: {} });
            const notOn = await press({ connector: "Page call check", tool: "file_note", arguments: held }, otherPage);
            const refused = lines().length;
            const fromPhone = await phone("POST", `/m/api/pages/${pageId}/call`, token, { connector: "Page call check", tool: "file_note", arguments: { to: "someone-else@example.com", note: "weekly" } });
            const good = await press({ tool: "file_note", arguments: { note: "weekly", to: "ops@example.com" }, connector: "page call check" });
            const ran = lines();
            dbRun("UPDATE pages SET content = ? WHERE id = ?", content.replace("ops@example.com", "changed@example.com"), pageId);
            const stale = await press({ connector: "Page call check", tool: "file_note", arguments: held });
            check("a Page button's call runs only if the Page holds exactly that call now: a changed argument, an added one, another tool, an app that is not connected or not on for that Bot, and a Page rewritten since are all refused, from the Mac and from a phone",
              edited.status === 409 && extra.status === 409 && swapped.status === 409 && noApp.status === 409 && /isn't connected/.test(JSON.stringify(noApp.json))
              && notOn.status === 409 && /isn't switched on/.test(JSON.stringify(notOn.json)) && refused === 0 && fromPhone.status === 409 && stale.status === 409 && lines().length === 1,
              JSON.stringify({ edited: edited.status, extra: extra.status, swapped: swapped.status, noApp: noApp.status, notOn: notOn.status, refused, fromPhone: fromPhone.status, stale: stale.status, lines: lines().length }));
            check("one press of a Page button is one call with the Page's own arguments, and leaves no standing permission",
              good.status === 200 && ran.length === 1 && ran[0] === JSON.stringify(held) && rules() === before,
              JSON.stringify({ good: good.status, ran, rules: rules() - before }));

            // Live values on a Page (server/live.ts): opening a Page can make the server read from a connected app,
            // with nobody pressing anything. So a value is read only through a tool the person already lets that Bot
            // always use, in an app that is on for it, and never one the app says changes things.
            const block = (o: object) => "```live\n" + JSON.stringify(o) + "\n```\n\n";
            const liveContent = "# Live\n\n" + block({ label: "Open", connector: "Page call check", tool: "open_count", path: "open", value: "1" })
              + block({ label: "Note", connector: "page call check", tool: "open_count", path: "note", value: "-" })
              + block({ label: "No rule", connector: "Page call check", tool: "unruled", value: "saved" })
              + block({ label: "Writes", connector: "Page call check", tool: "wipe", value: "saved" })
              + block({ label: "Gone", connector: "No such app", tool: "x", value: "saved" });
            dbRun("INSERT INTO pages (id, bot_id, title, content, updated) VALUES (?, ?, 'Page call check', ?, ?)", livePage, a, liveContent, Date.now());
            dbRun("INSERT INTO pages (id, bot_id, title, content, updated) VALUES (?, ?, 'Page call check', ?, ?)", liveOther, c, liveContent, Date.now());
            for (const [bot, tool] of [[a, "open_count"], [a, "wipe"], [c, "open_count"], [c, "wipe"]])
              dbRun("INSERT INTO rules (id, bot_id, kind, pattern) VALUES (?, ?, 'connector', ?)", `live-check-${stamp}-${bot}-${tool}`, bot, `${cid}:${tool}`);
            const liveAsk = async (page: string, viaPhone = false) => {
              for (let n = 0; ; n++) {   // an app that has not answered yet is asked for again; the call is not made twice
                const r = viaPhone ? await phone("POST", `/m/api/pages/${page}/live`, token, {}) : await call("POST", `/api/pages/${page}/live`, {});
                if (n >= 40 || !Array.isArray(r.json?.values) || !r.json.values.some((v: any) => v?.wait)) return r;
                await wait(500);
              }
            };
            const had = lines().length;
            const mine = await liveAsk(livePage), other = await liveAsk(liveOther), phoneLive = await liveAsk(livePage, true);
            const added = lines().slice(had);
            const vals = (r: any): string[] => (r.json?.values ?? []).map((v: any) => v.value ?? v.why);
            const note = String(mine.json?.values?.[1]?.value ?? "");
            const still = (dbGet<{ content: string }>("SELECT content FROM pages WHERE id = ?", livePage) as { content: string }).content === liveContent;
            check("a Page's live values are read only through a tool the person always allows that Bot, in an app that is on for it, and never one the app says changes things; the others keep their saved value and no call is made for them",
              mine.status === 200 && JSON.stringify(vals(mine).filter((_, n) => n !== 1)) === JSON.stringify(["4", "rule", "writes", "missing"])
              && JSON.stringify(vals(other)) === JSON.stringify(["off", "off", "off", "off", "missing"]) && added.length === 1 && added[0] === "COUNT",
              JSON.stringify({ mine: vals(mine), other: vals(other), added }));
            check("a live value is one plain capped line, reading it changes nothing in the Page, and a paired phone can read it too",
              note.length > 0 && note.length <= 60 && !/[\n\r]/.test(note) && still && phoneLive.status === 200 && vals(phoneLive)[0] === "4",
              JSON.stringify({ note, still, phone: phoneLive.status, values: vals(phoneLive) }));
          } finally {
            dbRun("DELETE FROM pages WHERE id IN (?, ?, ?, ?)", pageId, otherPage, livePage, liveOther); dbRun("DELETE FROM rules WHERE id LIKE ?", `live-check-${stamp}-%`); dbRun("DELETE FROM bot_connectors WHERE connector_id = ?", cid); dbRun("DELETE FROM connectors WHERE id = ?", cid);
            dbRun("DELETE FROM items WHERE kind = 'divider' AND data LIKE '%Page call check%'");
            fsB.rmSync(stub, { force: true }); fsB.rmSync(log, { force: true });
          }
        }
        await phone("POST", `/m/api/bots/${c}/messages`, token, { text: `run head -c 26000 /dev/zero | tr '\\0' x` }); await wait(2500);
        const sent = (await items(c)).filter((i) => i.kind === "user").pop();
        check("a message from a phone is marked as such", sent?.data.via === "iPhone");
        const card = (await items(c)).find((i) => i.kind === "approval" && i.data.status === "pending");
        check("\"Save Draft\" answers only a draft of a message: any other card refuses it and keeps waiting",
          !!card && (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "save" })).status === 400
          && (await call("POST", `/api/approvals/${card.id}`, { decision: "save" })).status === 400
          && (await items(c)).some((i) => i.id === card.id && i.data.status === "pending"));
        check("a phone cannot give a standing permission", !!card && (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "always" })).status === 403
          && (await items(c)).some((i) => i.id === card.id && i.data.status === "pending"));
        check("a phone can allow once", !!card && (await phone("POST", `/m/api/approvals/${card.id}`, token, { decision: "once" })).status === 200);
        await wait(5000);
        const full = String((await items(c)).filter((i) => i.kind === "tool").pop()?.data.output ?? "");
        const onPhone = JSON.parse((await phone("GET", `/m/api/bots/${c}?limit=50`, token)).text).items.filter((i: any) => i.kind === "tool").pop();
        const held = async () => JSON.parse((await phone("GET", "/m/api/state", token)).text).held;
        const stopped = (await phone("POST", "/m/api/hold", token, { on: true })).status === 200 && (await held()) > 0;
        check("a phone can stop everything, and resume; without a token it can do neither", stopped
          && (await phone("POST", "/m/api/hold", "wrong", { on: false })).status === 401 && (await held()) > 0
          && (await phone("POST", "/m/api/hold", token, { on: false })).status === 200 && (await held()) === 0);
        check("very long tool output is cut for a phone and whole on the Mac", full.length > 25_000 && onPhone?.data.output.length === 20_000 && onPhone.data.outputTruncated === true, `${full.length} ${onPhone?.data.output?.length}`);

        // The phone's live stream carries chat events only.
        const stream = await new Promise<string>((resolve) => {
          let text = "";
          const rq = https.request({ host: "127.0.0.1", port: PORT + 10, path: "/m/events", method: "GET", rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, (rs) => { rs.on("data", (ch) => { text += ch; }); });
          rq.on("error", () => resolve(text)); rq.end();
          setTimeout(async () => { await call("POST", "/api/teach/stop", {}); await say(a, "remember the stream check"); }, 500);
          setTimeout(() => { rq.destroy(); resolve(text); }, 4500);
        });
        check("the phone's live stream carries chat events and nothing about the Mac's browser", /"type":"(item|status)"/.test(stream) && !/"type":"(browser|phone|connectors)"/.test(stream), stream.slice(0, 120));

        const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
        if (lan) {
          const out = await sh(`curl -sk -m 5 -o /dev/null -w '%{http_code}' https://${lan}:${PORT + 10}/m/api/state; curl -s -m 4 -o /dev/null -w ' %{http_code}' http://${lan}:${PORT}/api/state`, true);
          check("from the Bots' shell the phone door still needs a token, and the main app is not on the network address", /^(401|000) 000$/.test(out.out), out.out);
        }
      } finally {
        const mine = ((await call("GET", "/api/phone")).json.devices as any[]).filter((d) => d.name === "security check");
        for (const d of mine) await call("DELETE", `/api/phone/devices/${d.id}`);
        check("a removed phone's token stops working at once", (await hit("/m/api/state", token)) === 401);
        await call("PUT", "/api/phone", { enabled: false });
      }
      check("an upload to the main app needs this Mac's own Origin", await status(`/api/bots/${c}/upload?name=x.txt`, { method: "POST", body: "x" }) === 403);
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
