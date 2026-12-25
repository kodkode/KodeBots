import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Raw, routes } from "./api.ts";
import { HttpError, body, botOr404, parse } from "./api.ts";
import { WORKSPACE, get, run, uid } from "./db.ts";
import { filesPutBack, submit, takeRetry } from "./agent.ts";
import { deletePage, restoreVersion, versionOf, versionsOf, writePage } from "./pages.ts";
import { AT_ONCE, forgetKept, keptFile, keptFiles, putBack } from "./kept.ts";
import { privatePath, sniffImage } from "./pictures.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { runRoutine, type Routine } from "./scheduler.ts";

// Routes about what Bots make and keep: their Pages and earlier versions, their notes, their files, and trying a failed
// message again. They are part of the list in api.ts, which loads this file; nothing else may load it first.

const MAX_DOWNLOAD = 100 * 1024 * 1024;
const noteInput = z.object({ text: z.string().trim().min(1).max(1000) });
const goneVersion = () => new HttpError(404, "That version is no longer kept.");

export const workRoutes: typeof routes = [
  ["pages.put", "PUT", /^\/api\/pages\/([\w-]+)$/, async (m, req) => {
    const p = parse(z.object({ title: z.string().min(1).max(120), content: z.string().max(200_000) }), await body(req));
    if (!writePage(m[1], p, "you")) throw new HttpError(404, "no such page");
    return {};
  }],
  ["pages.delete", "DELETE", /^\/api\/pages\/([\w-]+)$/, (m) => { deletePage(m[1]); return {}; }],
  // What a Page held before each change (pages.ts), and putting one of those back.
  ["pages.versions", "GET", /^\/api\/pages\/([\w-]+)\/versions$/, (m) => ({ versions: versionsOf(m[1]) })],
  ["pages.version", "GET", /^\/api\/pages\/([\w-]+)\/versions\/([\w-]+)$/, (m) => {
    const v = versionOf(m[1], m[2]);
    if (!v) throw goneVersion();
    return v;
  }],
  ["pages.restore", "POST", /^\/api\/pages\/([\w-]+)\/versions\/([\w-]+)\/restore$/, (m) => {
    if (!restoreVersion(m[1], m[2])) throw goneVersion();
    return {};
  }],

  ["bots.memory.create", "POST", /^\/api\/bots\/([\w-]+)\/memory$/, async (m, req) => {
    botOr404(m[1]);
    const id = uid();
    run("INSERT INTO memory (id, bot_id, text, ts) VALUES (?, ?, ?, ?)", id, m[1], parse(noteInput, await body(req)).text, Date.now());
    return { id };
  }],
  ["memory.patch", "PATCH", /^\/api\/memory\/([\w-]+)$/, async (m, req) => {
    const { text } = parse(noteInput, await body(req));
    if (!get("SELECT 1 FROM memory WHERE id = ?", m[1])) throw new HttpError(404, "That note is no longer there.");
    run("UPDATE memory SET text = ? WHERE id = ?", text, m[1]);
    return {};
  }],

  // "Try again" on an error: the same message, or the same routine, once more (takeRetry in agent.ts).
  ["items.retry", "POST", /^\/api\/items\/([\w-]+)\/retry$/, (m) => {
    const again = takeRetry(m[1]);
    if (!again) throw new HttpError(409, "This can't be tried again: the chat has moved on, or the Bot is working.");
    if ("routineId" in again) void runRoutine(get<Routine>("SELECT * FROM routines WHERE id = ?", again.routineId)!);
    else void submit(again.botId, again.job);
    return {};
  }],

  // Any file from the workspace, whole, to open or keep elsewhere. Always sent as a download of no particular type, so a
  // web page or a script a Bot wrote is never run by the interface.
  // What the files held before a Bot changed or deleted them (kept.ts): the list, one of them, putting some back, and
  // deleting them all for good.
  ["files.kept", "GET", /^\/api\/files\/kept$/, (_m, _req, url) => ({ files: keptFiles(url.searchParams.get("path") || undefined) })],
  ["files.kept.get", "GET", /^\/api\/files\/kept\/([\w-]+)$/, (m) => {
    const k = keptFile(m[1]);
    if (!k) throw goneVersion();
    const buf = Buffer.alloc(Math.min(k.size, 100_000)), fd = fs.openSync(k.file, "r");
    try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
    const binary = buf.includes(0);
    return { size: k.size, binary, truncated: k.size > buf.length, content: binary ? "" : buf.toString("utf8"), image: !!sniffImage(buf) };
  }],
  ["files.kept.restore", "POST", /^\/api\/files\/kept\/restore$/, async (_m, req) => {
    const { ids, step } = parse(z.object({ ids: z.array(z.string().max(64)).min(1).max(AT_ONCE), step: z.string().max(64).optional() }), await body(req));
    const { back, done, problems } = putBack(ids);
    if (!back.length) throw new HttpError(409, problems[0]);
    if (step) filesPutBack(step, done);
    return { back, problems };
  }],
  ["files.kept.delete", "DELETE", /^\/api\/files\/kept$/, () => { forgetKept(); return {}; }],
  ["files.raw", "GET", /^\/api\/files\/raw$/, async (_m, _req, url, who): Promise<Raw> => {
    const rel = url.searchParams.get("path") ?? "";
    let p: string, st: fs.Stats;
    try { p = resolveInWorkspace(rel); st = fs.statSync(p); } catch { throw new HttpError(404, "That file is no longer there."); }
    if (who.via === "phone" && privatePath(path.relative(fs.realpathSync(WORKSPACE), p))) throw new HttpError(404, "That part of the workspace can only be opened on the Mac.");
    if (!st.isFile()) throw new HttpError(400, "That is not a file.");
    if (st.size > MAX_DOWNLOAD) throw new HttpError(413, "This file is over 100 MB, so it can only be opened on the Mac.");
    return { raw: await fs.promises.readFile(p), type: "application/octet-stream", cache: "no-store", name: path.basename(rel) };
  }],
  // Shows a file in Finder. It is never opened from here: what a Bot made could be a program.
  ["files.reveal", "POST", /^\/api\/files\/reveal$/, async (_m, req) => {
    const sent = parse(z.object({ path: z.string().min(1).max(1200) }), await body(req));
    let p: string;
    try { p = resolveInWorkspace(sent.path); fs.statSync(p); } catch { throw new HttpError(404, "That file is no longer there."); }
    spawn("open", ["-R", p], { stdio: "ignore", detached: true }).unref();
    return {};
  }],
];
