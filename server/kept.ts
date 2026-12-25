import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, all, db, get, run, uid } from "./db.ts";
import { resolveInWorkspace, workspaceRoot } from "./sandbox.ts";

// What the Bots' files held before a Bot changed or deleted them, so a mistake can be taken back. A command says
// nothing about what it touches, so every ordinary file in the workspace has a second copy here, and after each
// step the two are compared: where they differ, the copy is what the file held before. On a Mac such a copy shares
// the file's own space on the disk (an APFS clone), so it costs nothing until one of them changes.
//
// The copies are outside the workspace, where no Bot can read them: a file you had removed stays out of their sight.

const KEPT = path.join(DATA_DIR, "kept"), NOW = path.join(KEPT, "now"), OLD = path.join(KEPT, "old");
const MAX_FILE = 100 * 1024 * 1024, MAX_FILES = 10_000;       // larger files, and files beyond this many, have no copy
const DAYS = 30, EACH = 20, MAX_BYTES = 1024 * 1024 * 1024;   // how long, how many of one file, and how much in all
const SKIP = new Set(["node_modules", "__pycache__", "venv"]); // what tools can make again

db.exec(`CREATE TABLE IF NOT EXISTS file_versions (
  id TEXT PRIMARY KEY, path TEXT NOT NULL, ts INTEGER NOT NULL, bot_id TEXT NOT NULL, what TEXT NOT NULL, size INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS file_versions_path ON file_versions (path);`);

/** How many files one press puts back; past that they are in the computer panel's list. */
export const AT_ONCE = 200;
export type What = "changed" | "deleted";
export type Change = { id: string; path: string; what: What };
export type KeptFile = { id: string; path: string; ts: number; bot_id: string; what: What; size: number };
/** `made`: when a Bot's step made it, 0 if it was there before. One made in the last hour is that work's own scratch:
 *  its going is kept too, but not spoken of in the chat. */
type Copy = { file: string; ino: number; size: number; mtime: number; ctime: number; made: number };
let copies: Map<string, Copy> | null = null; // null: not looked at since the app started
const working: string[] = [];                // the Bots with a step under way

const oldFile = (id: string) => path.join(OLD, id);
const gone = (e: any) => e?.code === "ENOENT" || e?.code === "ENOTDIR";

/** Every ordinary file, by its path in the workspace. Links are not followed: one could point out of the workspace. */
function* files(rel = ""): Generator<string> {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(path.join(workspaceRoot, rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    // Hidden files and Library are where tools keep their settings and sign-ins; those are not anyone's work.
    if (e.name.startsWith(".") || SKIP.has(e.name) || (!rel && e.name === "Library")) continue;
    const at = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) yield* files(at); else if (e.isFile()) yield at;
  }
}

function copy(rel: string, st: fs.Stats, made: number): Copy | null {
  const from = path.join(workspaceRoot, rel), file = path.join(NOW, uid());
  try {
    if (st.size > MAX_FILE || fs.realpathSync(from) !== from) return null;
    fs.copyFileSync(from, file, fs.constants.COPYFILE_FICLONE);
    return { file, ino: st.ino, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, made };
  } catch { fs.rmSync(file, { force: true }); return null; } // unreadable, or gone again already
}
const drop = (c: Copy | null | undefined) => { if (c) fs.rmSync(c.file, { force: true }); };
/** A file saved again with the same words has not changed. Only looked at when the size is the same too. */
const same = (a: string, b: string, size: number) => {
  if (size > 5_000_000) return false;
  try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; }
};

function keep(rel: string, c: Copy, what: What, by: string): Change {
  const id = uid();
  fs.renameSync(c.file, oldFile(id));
  run("INSERT INTO file_versions (id, path, ts, bot_id, what, size) VALUES (?, ?, ?, ?, ?, ?)", id, rel, Date.now(), by, what, c.size);
  return { id, path: rel, what };
}

/** Compares the workspace with the copies. What differs is kept as it was, in the name of `by` ("" for nobody known). */
function look(by: string): (Change & { scratch: boolean })[] {
  const first = !copies, out: (Change & { scratch: boolean })[] = [];
  if (!copies) {
    // The copies of the last run say nothing about now: what changed while the app was closed was not a Bot's doing.
    copies = new Map();
    fs.rmSync(NOW, { recursive: true, force: true });
    for (const d of [KEPT, NOW, OLD]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }
  const seen = new Set<string>(), fresh: [string, fs.Stats][] = [];
  let n = 0;
  for (const rel of files()) {
    if (++n > MAX_FILES) break;
    let st: fs.Stats;
    try { st = fs.lstatSync(path.join(workspaceRoot, rel)); } catch { continue; }
    if (!st.isFile()) continue;
    seen.add(rel);
    const c = copies.get(rel);
    if (!c) { fresh.push([rel, st]); continue; }
    if (c.ino === st.ino && c.size === st.size && c.mtime === st.mtimeMs && c.ctime === st.ctimeMs) continue;
    if (c.size === st.size && same(c.file, path.join(workspaceRoot, rel), st.size)) { Object.assign(c, { ino: st.ino, mtime: st.mtimeMs, ctime: st.ctimeMs }); continue; }
    out.push({ ...keep(rel, c, "changed", by), scratch: Date.now() - c.made < 3_600_000 });
    const next = copy(rel, st, c.made);
    if (next) copies.set(rel, next); else copies.delete(rel);
  }
  for (const [rel, c] of [...copies]) {
    if (seen.has(rel)) continue;
    // Moved or renamed: the same file under a new name is not a loss. Asked first, since a Mac's disk still finds
    // "Plan.md" by its old name after it became "plan.md", and a copy left under the old name would come back over the new.
    const to = fresh.findIndex(([, st]) => st.ino === c.ino && st.size === c.size && st.mtimeMs === c.mtime);
    if (to < 0) try { if (fs.lstatSync(path.join(workspaceRoot, rel)).isFile()) continue; } catch (e) { if (!gone(e)) continue; }
    copies.delete(rel);
    if (to >= 0) { const [[now, st]] = fresh.splice(to, 1); copies.set(now, { ...c, ctime: st.ctimeMs }); continue; }
    out.push({ ...keep(rel, c, "deleted", by), scratch: Date.now() - c.made < 3_600_000 });
  }
  for (const [rel, st] of fresh) { const c = copy(rel, st, !first && by && by !== "you" ? Date.now() : 0); if (c) copies.set(rel, c); }
  if (out.length || first) trim();
  return out;
}

/** The oldest go: after a month, past twenty of one file, or when all of them together take too much room. */
function trim() {
  const rows = all<KeptFile>("SELECT * FROM file_versions ORDER BY ts DESC, rowid DESC"), of = new Map<string, number>(), have = new Set<string>();
  let bytes = 0;
  for (const r of rows) {
    const n = (of.get(r.path) ?? 0) + 1;
    of.set(r.path, n);
    if (n <= EACH && r.ts > Date.now() - DAYS * 86_400_000 && bytes + r.size <= MAX_BYTES && fs.existsSync(oldFile(r.id))) { bytes += r.size; have.add(r.id); }
    else { run("DELETE FROM file_versions WHERE id = ?", r.id); fs.rmSync(oldFile(r.id), { force: true }); }
  }
  for (const f of fs.readdirSync(OLD)) if (!have.has(f)) fs.rmSync(path.join(OLD, f), { force: true });
}

/** Around a step that may touch files. `end` says what it changed or deleted. Keeping copies must never be why a step
 *  fails, so trouble here (a full disk) is written to the log and the step goes on. */
export function startStep(botId: string): { end: () => { changes: Change[]; lost: number } } {
  // What is found now happened before this step: by the one other Bot at work, or by nobody known.
  const others = [...new Set(working)].filter((b) => b !== botId);
  try { look(others.length === 1 ? others[0] : ""); } catch (e) { console.error("kept files:", e); }
  working.push(botId);
  return {
    end: () => {
      working.splice(working.indexOf(botId), 1);
      try {
        const all = look(botId);
        // What the chat speaks of: files that were there before this Bot came, first those that are gone.
        const told = all.filter((c) => !c.scratch).sort((a, b) => Number(b.what === "deleted") - Number(a.what === "deleted"));
        return { changes: told.slice(0, AT_ONCE).map(({ id, path, what }) => ({ id, path, what })), lost: told.filter((c) => c.what === "deleted").length };
      } catch (e) { console.error("kept files:", e); return { changes: [], lost: 0 }; }
    },
  };
}

export const keptFiles = (of?: string) => of
  ? all<KeptFile>("SELECT * FROM file_versions WHERE path = ? ORDER BY ts DESC, rowid DESC", of)
  : all<KeptFile>("SELECT * FROM file_versions ORDER BY ts DESC, rowid DESC LIMIT 500");
export function keptFile(id: string): (KeptFile & { file: string }) | null {
  const r = get<KeptFile>("SELECT * FROM file_versions WHERE id = ?", id);
  return r && fs.existsSync(oldFile(r.id)) ? { ...r, file: oldFile(r.id) } : null;
}

/** Puts these back where they were. What is there now is kept first, so this can be taken back as well. */
export function putBack(ids: string[]): { back: string[]; done: string[]; problems: string[] } {
  const back: string[] = [], done: string[] = [], problems: string[] = [];
  look("");
  for (const id of ids) {
    try { back.push(putOne(id)); done.push(id); } catch (e) { problems.push(e instanceof Error ? e.message : String(e)); }
  }
  look("you");
  return { back, done, problems };
}
function putOne(id: string): string {
  const k = keptFile(id);
  if (!k) throw new Error("That version is no longer kept.");
  const to = resolveInWorkspace(k.path);
  if (fs.existsSync(to) && !fs.statSync(to).isFile()) throw new Error(`There is a folder named ${k.path} now. Rename it first.`);
  // Nothing is written over that could not be brought back: too large, or one file too many, and it has no copy.
  if (fs.existsSync(to) && !copies?.has(k.path)) throw new Error(`${k.path} is there now and no copy of it can be kept, so it was left as it is. Rename it first.`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // Written beside it and moved into place, so a full disk never leaves half a file.
  const part = path.join(path.dirname(to), `.${uid()}.part`);
  try {
    fs.copyFileSync(k.file, part, fs.constants.COPYFILE_FICLONE);
    fs.chmodSync(part, (fs.statSync(k.file).mode & 0o777) | 0o600);
    fs.utimesSync(part, new Date(), new Date());
    fs.renameSync(part, to);
  } finally { fs.rmSync(part, { force: true }); }
  return k.path;
}

/** Deletes every kept version for good. */
export function forgetKept() {
  run("DELETE FROM file_versions");
  fs.rmSync(KEPT, { recursive: true, force: true });
  copies = null;
}
