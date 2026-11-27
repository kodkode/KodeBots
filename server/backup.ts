import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { DATA_DIR, db } from "./db.ts";

// Backups of everything in data/ that cannot be made again: the database (Bots, chats, memory, routines,
// Pages, settings), the encrypted keys, the Apple push key (Apple gives it out once), the tunnel's sign-in,
// the phone certificate (paired phones trust only it), Bot pictures and the Bots' workspace.
// Left out because they can be made again or are large: the browser profile, the voice model and logs.
//
// They go outside data/ so that losing or deleting that folder does not take the backups with it. A development
// copy (BOTCLAW_DEV=1) keeps its own inside its data folder, so tests never touch the real ones. (The released app
// also sets BOTCLAW_DATA, to point at the project's data/, so that variable cannot tell the two apart.)
export const BACKUP_DIR = process.env.BOTCLAW_BACKUPS
  ? path.resolve(process.env.BOTCLAW_BACKUPS)
  : process.env.BOTCLAW_DEV === "1"
    ? path.join(DATA_DIR, "backups-auto")
    : path.join(os.homedir(), "Library", "Application Support", "KodeBots", "Backups");

const MARK = "kodebots-backup.json";
const KEEP_DAYS = 7;
const KEEP_AT_LEAST = 3;
const FILES = ["secrets.enc", "phone-cert.pem", "phone-key.pem", "browser-cookies.json"];
const FOLDERS = ["push", "tunnel", "avatars"];
// Inside the workspace: tool caches a Bot's commands make, and anything too big to keep seven copies of.
const SKIP_IN_WORKSPACE = new Set(["node_modules", ".cache", "Caches", ".npm", ".Trash"]);
const MAX_FILE = 100 * 1024 * 1024;

export type BackupInfo = { name: string; ts: number; bytes: number; reason: string };
let busy = false;
let lastError: { ts: number; message: string } | null = null;

const pad = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;

function sizeOf(p: string): number {
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.isFile() ? st.size : 0;
  return fs.readdirSync(p).reduce((sum, f) => sum + sizeOf(path.join(p, f)), 0);
}

/** Backups already made, newest first. Only folders this app made (they carry its marker) are listed. */
export function listBackups(): BackupInfo[] {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  const out: BackupInfo[] = [];
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    try {
      const mark = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, name, MARK), "utf8"));
      out.push({ name, ts: Number(mark.ts), bytes: Number(mark.bytes) || 0, reason: String(mark.reason ?? "") });
    } catch { /* not one of ours, or unfinished */ }
  }
  return out.sort((a, b) => b.ts - a.ts);
}

export function backupStatus() {
  return { dir: BACKUP_DIR, busy, error: lastError, keepDays: KEEP_DAYS, backups: listBackups() };
}

/** Copy everything worth keeping into a new dated folder, then drop old ones. Never leaves a half-made backup. */
export async function backupNow(reason: "nightly" | "manual"): Promise<BackupInfo> {
  if (busy) throw new Error("A backup is already being made.");
  busy = true;
  const now = new Date();
  const name = stamp(now);
  const partial = path.join(BACKUP_DIR, `.partial ${name}`);
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(BACKUP_DIR, 0o700); // it holds the push key and the tunnel's sign-in
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { mode: 0o700 });

    // A consistent copy of the live database, written while the app keeps running.
    db.exec(`VACUUM INTO '${path.join(partial, "botclaw.db").replaceAll("'", "''")}'`);

    for (const f of FILES) {
      const from = path.join(DATA_DIR, f);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(partial, f));
    }
    for (const d of FOLDERS) {
      const from = path.join(DATA_DIR, d);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(partial, d), { recursive: true, preserveTimestamps: true });
    }
    const skipped: string[] = [];
    const ws = path.join(DATA_DIR, "workspace");
    if (fs.existsSync(ws)) copyWorkspace(ws, path.join(partial, "workspace"), ws, skipped);
    fs.writeFileSync(path.join(partial, "HOW TO RESTORE.txt"), [
      "A KodeBots backup.",
      "",
      "To restore: quit KodeBots (scripts/login-item.sh off, or stop the app), then copy these files and",
      "folders into the project's data/ folder, replacing what is there, and start it again.",
      "",
      "secrets.enc (saved model keys, connector tokens and vault logins) opens only on the Mac whose",
      "Keychain holds its key (the Keychain item named \"BotClaw\"). On another Mac, delete it and enter",
      "your keys again; everything else works as it is.",
      skipped.length ? `\nLeft out of workspace/:\n${skipped.map((s) => `- ${s}`).join("\n")}` : "",
    ].join("\n"));
    const bytes = sizeOf(partial);
    fs.writeFileSync(path.join(partial, MARK), JSON.stringify({ ts: now.getTime(), bytes, reason, skipped }));
    fs.renameSync(partial, path.join(BACKUP_DIR, name));
    lastError = null;
    prune();
    return { name, ts: now.getTime(), bytes, reason };
  } catch (err) {
    fs.rmSync(partial, { recursive: true, force: true });
    lastError = { ts: Date.now(), message: err instanceof Error ? err.message : String(err) };
    console.error("Backup failed:", lastError.message);
    throw err;
  } finally {
    busy = false;
  }
}

/** Copy the Bots' workspace entry by entry. Bots write there, so anything odd in it (a link, a pipe, a file it
 *  cannot read, a huge file) is left out and listed, never allowed to fail the backup of everything else. */
function copyWorkspace(from: string, to: string, root: string, skipped: string[]) {
  fs.mkdirSync(to, { recursive: true });
  let names: string[];
  try { names = fs.readdirSync(from); } catch { skipped.push(`${path.relative(root, from) || "."}/ (could not be read)`); return; }
  for (const name of names) {
    const src = path.join(from, name), dst = path.join(to, name), rel = path.relative(root, src);
    try {
      const st = fs.lstatSync(src);
      if (st.isDirectory()) { if (!SKIP_IN_WORKSPACE.has(name)) copyWorkspace(src, dst, root, skipped); }
      else if (!st.isFile()) skipped.push(`${rel} (${st.isSymbolicLink() ? "a link" : "not a regular file"})`); // a link could point anywhere on the Mac
      else if (st.size > MAX_FILE) skipped.push(`${rel} (over 100 MB)`);
      else { fs.copyFileSync(src, dst); fs.utimesSync(dst, st.atime, st.mtime); }
    } catch (err) {
      skipped.push(`${rel} (could not be copied: ${(err as NodeJS.ErrnoException).code ?? "error"})`);
    }
  }
}

/** Keep a week of backups, and always the newest few however old they are. */
function prune() {
  const cutoff = Date.now() - KEEP_DAYS * 86400_000;
  listBackups().forEach((b, i) => {
    if (i >= KEEP_AT_LEAST && b.ts < cutoff) fs.rmSync(path.join(BACKUP_DIR, b.name), { recursive: true, force: true });
  });
}

/** Show a backup (or the backups folder) in Finder. */
export function revealBackup(name?: string) {
  const known = name ? listBackups().find((b) => b.name === name) : null;
  if (name && !known) throw new Error("No such backup.");
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const target = known ? path.join(BACKUP_DIR, known.name) : BACKUP_DIR;
  spawn("open", known ? ["-R", target] : [target], { stdio: "ignore", detached: true }).unref();
}

// One backup a night: between 2 and 6 in the morning when the last is over 20 hours old, or at any hour once
// it is over 36 hours old (the Mac was asleep or off overnight). Checked every 10 minutes.
export function startBackups() {
  const check = () => {
    const last = listBackups()[0]?.ts ?? 0;
    const age = Date.now() - last;
    const hour = new Date().getHours();
    if (busy || !(age > 36 * 3600_000 || (age > 20 * 3600_000 && hour >= 2 && hour < 6))) return;
    void backupNow("nightly").catch(() => { /* recorded in lastError and shown under Settings */ });
  };
  setTimeout(check, 60_000);
  setInterval(check, 10 * 60_000);
}
