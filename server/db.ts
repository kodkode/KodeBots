import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");
// BOTCLAW_DATA points a second copy of the app (for development and tests) at its own data folder.
export const DATA_DIR = process.env.BOTCLAW_DATA ? path.resolve(process.env.BOTCLAW_DATA) : path.join(ROOT, "data");
// The one folder Bots can write to. Everything else in DATA_DIR (database, keys) stays outside it.
export const WORKSPACE = path.join(DATA_DIR, "workspace");
fs.mkdirSync(WORKSPACE, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, "botclaw.db"));
db.exec("PRAGMA busy_timeout = 5000"); // another program writing at the same moment (a check script, a backup tool) is waited for
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, base_url TEXT
);
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, job TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL DEFAULT 'medium',
  network INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, provider_id TEXT NOT NULL, model TEXT NOT NULL,
  system TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, conv_id TEXT NOT NULL, raw TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, conv_id TEXT, ts INTEGER NOT NULL,
  kind TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS items_bot ON items (bot_id, ts);
CREATE TABLE IF NOT EXISTS memory (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL,
  schedule TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, last_run INTEGER, next_run INTEGER
);
CREATE TABLE IF NOT EXISTS usage (
  bot_id TEXT NOT NULL, day TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  cached INTEGER NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (bot_id, day)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL, url TEXT, command TEXT, args TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bot_connectors (
  bot_id TEXT NOT NULL, connector_id TEXT NOT NULL, PRIMARY KEY (bot_id, connector_id)
);
CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, pattern TEXT NOT NULL
);
`);

// Added after the first version; older databases get the column here.
try { db.exec("ALTER TABLE conversations ADD COLUMN tools_hash TEXT NOT NULL DEFAULT ''"); } catch {}

for (const ddl of [
  "ALTER TABLE bots ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE bots ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE bots ADD COLUMN section TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE bots ADD COLUMN shape TEXT NOT NULL DEFAULT 'squircle'",
  "ALTER TABLE bots ADD COLUMN avatar INTEGER NOT NULL DEFAULT 0", // bumps on each upload; 0 = none
  "ALTER TABLE bots ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE bots ADD COLUMN notifications INTEGER NOT NULL DEFAULT 1",
  "ALTER TABLE bots ADD COLUMN auto_review INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE bots ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE bots ADD COLUMN label TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE conversations ADD COLUMN tokens INTEGER NOT NULL DEFAULT 0", // size of the last request, in tokens
  // Group chats: '' means the Bot's own one-to-one chat. Each Bot keeps a separate conversation per group.
  "ALTER TABLE conversations ADD COLUMN group_id TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE items ADD COLUMN group_id TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE inbox ADD COLUMN group_id TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE routines ADD COLUMN kind TEXT NOT NULL DEFAULT 'schedule'", // 'schedule' or 'webhook'
  "ALTER TABLE routines ADD COLUMN hook_key TEXT",
  // Costs (2026-11-27): dollars per Bot and day, priced per call (see costs.ts); cache writes kept apart from
  // other input; tokens from models whose price is unknown.
  "ALTER TABLE usage ADD COLUMN cost REAL NOT NULL DEFAULT 0",
  "ALTER TABLE usage ADD COLUMN cache_write INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE usage ADD COLUMN unpriced INTEGER NOT NULL DEFAULT 0",
]) { try { db.exec(ddl); } catch {} }
// Shape names from before the avatar redesign.
// The Bot colours were replaced with the reference's own, brighter ones (2026-11-25). A Bot wearing an old
// palette colour moves to the same place in the new palette; a colour chosen any other way is left alone.
db.exec("UPDATE bots SET color = '#94633d' WHERE lower(color) = '#8a6a3c'; UPDATE bots SET color = '#ff2a3f' WHERE lower(color) = '#d5534a'; UPDATE bots SET color = '#ff6a00' WHERE lower(color) = '#e07f2e'; UPDATE bots SET color = '#ff9800' WHERE lower(color) = '#e3a637'; UPDATE bots SET color = '#00c96f' WHERE lower(color) = '#6fc16d'; UPDATE bots SET color = '#04bba8' WHERE lower(color) = '#6cb3a4'; UPDATE bots SET color = '#1285ff' WHERE lower(color) = '#5f8df0'; UPDATE bots SET color = '#9359ff' WHERE lower(color) = '#8b5cf6'; UPDATE bots SET color = '#ff309d' WHERE lower(color) = '#de5598';");
db.exec("UPDATE bots SET shape = 'square' WHERE shape = 'squircle'; UPDATE bots SET shape = 'blob' WHERE shape = 'shield'; UPDATE bots SET shape = 'cloud' WHERE shape = 'flower';");
db.exec(`
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY, routine_id TEXT NOT NULL, ts INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS phone_devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL, read_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL, bot_id TEXT NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (group_id, bot_id)
);
`);
for (const ddl of ["ALTER TABLE inbox ADD COLUMN group_id TEXT NOT NULL DEFAULT ''"]) { try { db.exec(ddl); } catch {} }
db.exec("CREATE INDEX IF NOT EXISTS items_group ON items (group_id, ts)");
db.exec("CREATE INDEX IF NOT EXISTS items_ts ON items (ts)"); // the Record reads all Bots together, back in time
try { db.exec("ALTER TABLE rules ADD COLUMN kind TEXT NOT NULL DEFAULT 'command'"); } catch {}
try { db.exec("ALTER TABLE bots ADD COLUMN browser INTEGER NOT NULL DEFAULT 0"); } catch {}
// When "Always allow" was chosen. 0 = before this was kept (2026-12-24).
try { db.exec("ALTER TABLE rules ADD COLUMN ts INTEGER NOT NULL DEFAULT 0"); } catch {}
// Where Apple reaches this phone with a notification ("" = it has not asked for any). See push.ts.
try { db.exec("ALTER TABLE phone_devices ADD COLUMN push_token TEXT NOT NULL DEFAULT ''"); } catch {}
// "phone" or "mac": another Mac pairs through the same door and opens this Mac's interface in its KodeBots app.
try { db.exec("ALTER TABLE phone_devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'phone'"); } catch {}
// A Bot's own time zone for its daily routines ("Europe/London"); "" is this Mac's.
try { db.exec("ALTER TABLE bots ADD COLUMN timezone TEXT NOT NULL DEFAULT ''"); } catch {}
// A routine the app made itself: "checkin" is the Primary Bot's daily check-in, which follows the primary role.
try { db.exec("ALTER TABLE routines ADD COLUMN builtin TEXT NOT NULL DEFAULT ''"); } catch {}
// What starts a routine from outside, as JSON (see hooks.ts): a webhook's source, an email's or a Slack message's filters.
try { db.exec("ALTER TABLE routines ADD COLUMN trigger TEXT NOT NULL DEFAULT '{}'"); } catch {}
// What a routine that watches a page or an app saw at its last check, as fingerprints (watch.ts).
try { db.exec("ALTER TABLE routines ADD COLUMN watch_state TEXT NOT NULL DEFAULT '{}'"); } catch {}
// 1: each run of this routine starts from a fresh conversation instead of continuing the Bot's chat (see agent.ts).
try { db.exec("ALTER TABLE routines ADD COLUMN fresh INTEGER NOT NULL DEFAULT 0"); } catch {}
// Things pinned to the top of a Bot's Library (see library.ts).
db.exec("CREATE TABLE IF NOT EXISTS library_pins (bot_id TEXT NOT NULL, key TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (bot_id, key))");
// The apps a Bot may read and never change (connectors.ts). Kept apart from which apps it has, so switching an app off
// and on again, also from a phone, does not lift it.
db.exec("CREATE TABLE IF NOT EXISTS app_reads (bot_id TEXT NOT NULL, connector_id TEXT NOT NULL, PRIMARY KEY (bot_id, connector_id))");
// The link a Page is shared by (see share.ts), or "" when it is not shared.
try { db.exec("ALTER TABLE pages ADD COLUMN share TEXT NOT NULL DEFAULT ''"); } catch {}
// Who wrote what a Page holds now ("you", "bot", or "" from before this was kept), and what it held earlier (pages.ts).
try { db.exec("ALTER TABLE pages ADD COLUMN by TEXT NOT NULL DEFAULT ''"); } catch {}
db.exec(`CREATE TABLE IF NOT EXISTS page_versions (
  id TEXT PRIMARY KEY, page_id TEXT NOT NULL, ts INTEGER NOT NULL, by TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS page_versions_page ON page_versions (page_id);`);

const seed: [string, string, string, string | null][] = [
  ["anthropic", "Claude (Anthropic)", "anthropic", null],
  ["openai", "OpenAI", "openai-compat", "https://api.openai.com/v1"],
  ["xai", "xAI Grok", "openai-compat", "https://api.x.ai/v1"],
  ["openrouter", "OpenRouter", "openai-compat", "https://openrouter.ai/api/v1"],
  ["ollama", "Ollama (local)", "openai-compat", "http://localhost:11434/v1"],
  ["mock", "Mock (no key, for testing)", "mock", null],
];
/** The providers the app comes with. */
export const OWN_PROVIDERS = new Set(seed.map((row) => row[0]));
for (const row of seed) {
  db.prepare("INSERT OR IGNORE INTO providers (id, name, kind, base_url) VALUES (?, ?, ?, ?)").run(...row);
}
export const uid = () => randomUUID();
export const all = <T = any>(sql: string, ...args: any[]) => db.prepare(sql).all(...args) as T[];
export const get = <T = any>(sql: string, ...args: any[]) => db.prepare(sql).get(...args) as T | undefined;
export const run = (sql: string, ...args: any[]) => db.prepare(sql).run(...args);

// Saved secrets (API keys, connector tokens) are encrypted on disk with AES-256-GCM. The encryption key
// is a random value kept in the macOS Keychain, so the file alone is useless if copied, backed up or synced.
// Secrets are never sent to the browser or to a model, and the Bots' sandbox can reach neither the file
// nor the Keychain.
const SECRETS = path.join(DATA_DIR, "secrets.enc");
const LEGACY_SECRETS = path.join(DATA_DIR, "secrets.json"); // plain text, from before encryption was added
const KEYCHAIN = ["-s", "BotClaw", "-a", "secrets-key"];

let master: Buffer | undefined;
function masterKey(): Buffer {
  if (master) return master;
  const found = spawnSync("/usr/bin/security", ["find-generic-password", ...KEYCHAIN, "-w"], { encoding: "utf8" });
  if (found.status === 0 && found.stdout.trim()) return (master = Buffer.from(found.stdout.trim(), "base64"));
  if (found.status !== 44) { // 44 = no such item; anything else means the Keychain is locked or refused
    throw new Error("Could not read KodeBots's encryption key from the macOS Keychain. Unlock the Keychain and try again.");
  }
  if (fs.existsSync(SECRETS)) {
    throw new Error("KodeBots's encryption key is missing from the macOS Keychain, so saved keys cannot be read. Delete data/secrets.enc and enter your keys again.");
  }
  const key = randomBytes(32);
  // Passed on standard input, not as an argument, so it never shows in the process list.
  const added = spawnSync("/usr/bin/security", ["-i"], {
    input: `add-generic-password -U ${KEYCHAIN.join(" ")} -j "Encrypts KodeBots saved keys" -w ${key.toString("base64")}\n`, encoding: "utf8",
  });
  if (added.status !== 0) throw new Error("Could not store KodeBots's encryption key in the macOS Keychain.");
  return (master = key);
}

function writeSecrets(s: Record<string, string>) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(s), "utf8"), cipher.final()]);
  const out = JSON.stringify({ v: 1, iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
  fs.writeFileSync(SECRETS + ".tmp", out, { mode: 0o600 });
  fs.renameSync(SECRETS + ".tmp", SECRETS);
}
function readSecrets(): Record<string, string> {
  if (!fs.existsSync(SECRETS)) return {};
  const f = JSON.parse(fs.readFileSync(SECRETS, "utf8"));
  const decipher = createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(f.iv, "base64"));
  decipher.setAuthTag(Buffer.from(f.tag, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(f.data, "base64")), decipher.final()]).toString("utf8"));
}

// One-time move of keys saved before encryption existed: encrypt them, then overwrite and remove the old file.
if (fs.existsSync(LEGACY_SECRETS)) {
  const old = JSON.parse(fs.readFileSync(LEGACY_SECRETS, "utf8")) as Record<string, string>;
  writeSecrets({ ...old, ...readSecrets() });
  fs.writeFileSync(LEGACY_SECRETS, "0".repeat(fs.statSync(LEGACY_SECRETS).size));
  fs.unlinkSync(LEGACY_SECRETS);
}

export function getKey(providerId: string): string | undefined {
  return readSecrets()[providerId] || undefined;
}
export function setKey(providerId: string, key: string) {
  const s = readSecrets();
  if (key) s[providerId] = key; else delete s[providerId];
  writeSecrets(s);
}

export function hasRule(botId: string, kind: string, pattern: string): boolean {
  return !!get("SELECT 1 FROM rules WHERE bot_id = ? AND kind = ? AND pattern = ?", botId, kind, pattern);
}

// What each routine run cost, in dollars (2026-11-27).
try { db.exec("ALTER TABLE routine_runs ADD COLUMN cost REAL"); } catch {}

// --- App settings and usage ----------------------------------------------------------------
const DEFAULTS: Record<string, string> = {
  // Dollars (all Bots together) per day after which unattended work pauses. Chat is never blocked. 0 = no cap.
  // It replaced a cap counted in tokens ("daily_cap", no longer read) on 2026-11-27.
  daily_cap_usd: "5",
  model_prices: "{}",  // prices per million tokens for models the app has no price for: { model: { input, output } }
  phone_access: "0",   // the separate, paired-phone listener: off until switched on in Settings
  phone_remote: "1",   // let paired phones in from away too, once a tunnel is set up (scripts/tunnel.sh); nothing without one
  about_you: "",       // facts about the user shared by every Bot
  // When a conversation's requests grow past this many tokens, the Bot writes itself handover notes and
  // a fresh conversation starts from them. Keeps cost per message from growing without limit. 0 = never.
  rollover_tokens: "150000",
  review_rules: "[]",  // Auto Review custom rules: [{ mode: "allow" | "ask", text }]
  theme: "dark",       // "dark" | "light" | "system"
  accent: "bot",       // "bot" | "neutral"
};
export function getSetting(key: string): string {
  return get<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value ?? DEFAULTS[key] ?? "";
}
/** The time zone a Bot's daily routines follow: its own if it has one, else the one chosen in Settings, else "" (this Mac's). */
export const zoneFor = (botZone: string | undefined | null) => botZone || getSetting("timezone");
export function setSetting(key: string, value: string) {
  run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
}
export const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
// Usage is recorded, and priced, by charge() in costs.ts.
export function tokensToday(): number {
  return get<{ t: number }>("SELECT COALESCE(SUM(input + output), 0) AS t FROM usage WHERE day = ?", today())!.t;
}

/** Called once when the app starts (not by a script that only opens the database while the app runs).
 *  Cards and steps cannot survive a restart: nothing is waiting on them or running them any more. */
export function closeUnfinished() {
  for (const row of db.prepare("SELECT id, kind, data FROM items WHERE kind IN ('approval', 'secure_form', 'tool') AND json_extract(data, '$.status') IN ('pending', 'running')").all() as any[]) {
    const data = JSON.parse(row.data);
    if (row.kind === "approval") data.status = "expired";
    else if (row.kind === "secure_form") data.status = "stopped";
    else { data.status = "error"; data.output = "KodeBots restarted before this step finished."; }
    db.prepare("UPDATE items SET data = ? WHERE id = ?").run(JSON.stringify(data), row.id);
  }
  // What a routine's fresh run was working from, left behind when the app stopped in the middle of it.
  db.exec("DELETE FROM history WHERE conv_id IN (SELECT id FROM conversations WHERE group_id = 'fresh'); DELETE FROM conversations WHERE group_id = 'fresh'");
}
