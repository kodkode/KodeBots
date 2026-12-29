// Pictures in a conversation. When a Bot's step saves or downloads an image into the workspace, or its reply
// names one that is there, the chat shows it. The server decides which, and stores the workspace paths on the
// chat item as `pics`; the Mac's interface and the phone app only ever load those, through the files route that
// serves a workspace image's bytes. Nothing a message links to on the internet is ever loaded: a web page a Bot
// read must not be able to make the app fetch an address of its choosing.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolveInWorkspace, runSandboxed, workspaceRoot } from "./sandbox.ts";
import type { ImageInput } from "./providers/types.ts";

export type ImageType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** Only real raster images count, judged by their first bytes. An SVG or a script named ".png" does not. */
export function sniffImage(b: Buffer): ImageType | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (b.subarray(0, 4).toString() === "GIF8") return "image/gif";
  return null;
}

/** The largest image the files route serves and a chat shows. */
export const MAX_PICTURE = 15_000_000;

/** True for a path inside the workspace that is a tool's own business, not work to show: anything hidden (".config") and the shell's Library. */
export function privatePath(rel: string) {
  const parts = rel.split(path.sep).filter((x) => x && x !== ".");
  return parts.some((x) => x.startsWith(".")) || parts[0] === "Library";
}

/** The image at this workspace path, or null if there is none, it is too large, or it is not really an image. */
export function readPicture(rel: string): { raw: Buffer; type: ImageType } | null {
  try {
    const p = resolveInWorkspace(rel);
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > MAX_PICTURE) return null;
    const raw = fs.readFileSync(p);
    const type = sniffImage(raw);
    return type ? { raw, type } : null;
  } catch { return null; }
}

const NAMED = /(?:[\w.@+~-]+\/)*[\w.@+~-]+\.(?:png|jpe?g|gif|webp)\b/gi;

/**
 * The workspace images this text names. `since` keeps only files written at or after that moment (what a step
 * just made), and then a bare file name is also tried for anything that looks like part of an address, because
 * "curl -O https://site/a/cat.png" saves "cat.png". `skip` holds paths already shown in this turn.
 */
export function picturesIn(text: string, opts: { since?: number; skip?: Set<string>; max?: number } = {}): string[] {
  const found: string[] = [];
  const root = fs.realpathSync(workspaceRoot);
  const seen = new Set<string>();
  for (const match of text.slice(0, 200_000).matchAll(NAMED)) {
    let token = match[0];
    const before = text.slice(Math.max(0, match.index! - 1), match.index!);
    // A path written in full, from the workspace's own folder, is the same file as its relative form.
    const full = text.slice(Math.max(0, match.index! - root.length - 1), match.index!);
    if (before === "/" && !full.endsWith(root + "/") && !full.endsWith(workspaceRoot + "/")) token = "";
    const candidates = [token, ...(opts.since !== undefined ? [path.basename(match[0])] : [])].filter(Boolean);
    for (const rel of candidates) {
      const clean = path.normalize(rel);
      if (seen.has(clean) || opts.skip?.has(clean) || privatePath(clean)) continue;
      seen.add(clean);
      try {
        const p = resolveInWorkspace(clean);
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > MAX_PICTURE || st.size < 16) continue;
        if (opts.since !== undefined && st.mtimeMs < opts.since) continue;
        const fd = fs.openSync(p, "r"); const head = Buffer.alloc(16);
        try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
        if (!sniffImage(head)) continue;
        found.push(clean);
        opts.skip?.add(clean);
        break;
      } catch { /* not there, or outside the workspace */ }
    }
    if (found.length >= (opts.max ?? 6)) break;
  }
  return found;
}

// --- What a model is shown -------------------------------------------------------------------
// A picture goes to a model small: at most 1568 pixels on its long side, and a JPEG unless it is small already.
// Larger ones cost more and are scaled down by the service anyway, and Claude refuses any picture over 2000
// pixels once a request holds more than twenty, which a long chat with photos reaches. Formats a model does not
// take (an iPhone's HEIC, TIFF, BMP, AVIF) are converted. The work is done by macOS's own `sips`; where it is
// missing, a picture that is small enough goes as it is and anything else is left out, with the reason said.

/** A picture that is none of the four a chat shows, but that can be converted to one. */
export type OtherPicture = "heic" | "avif" | "tiff" | "bmp";
export function otherPicture(b: Buffer): OtherPicture | null {
  if (b.length >= 12 && b.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = b.subarray(8, 12).toString("latin1");
    if (/^(heic|heix|heim|heis|hevc|hevx|hevm|hevs|mif1|msf1)$/.test(brand)) return "heic";
    if (/^(avif|avis)$/.test(brand)) return "avif";
  }
  if (b.length >= 4 && (b.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00])) || b.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a])))) return "tiff";
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d && b.readUInt32LE(2) === b.length) return "bmp";
  return null;
}
/** True for bytes that are a picture of any kind this app can show a model. */
export const isPicture = (b: Buffer) => !!(sniffImage(b) || otherPicture(b));

/** Width and height read from the picture's own first bytes, or null when they are not where they should be. */
export function pictureSize(b: Buffer, type: ImageType): { w: number; h: number } | null {
  try {
    if (type === "image/png") return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (type === "image/gif") return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
    if (type === "image/webp") {
      const kind = b.subarray(12, 16).toString("latin1");
      if (kind === "VP8 ") return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 }; }
      if (kind === "VP8X") return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
      return null;
    }
    // JPEG: walk the segments to the one that starts the picture data, which holds the size.
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }                                   // padding
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd9)) { i += 2; continue; }  // markers with nothing after them
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      if (m === 0xda) return null;
      i += 2 + b.readUInt16BE(i + 2);
    }
  } catch { /* shorter than its header says */ }
  return null;
}

/** The longest side a model is shown, the size under which a picture goes unchanged, and the most that is ever sent. */
export const LONG_SIDE = 1568;
const SMALL = 1_500_000, MOST = 3_700_000, MAX_SOURCE = 40_000_000;
// `BOTCLAW_SIPS` points tests at a stand-in where there is no macOS.
const SIPS = process.env.BOTCLAW_SIPS || "/usr/bin/sips";
const EXT: Record<ImageType | OtherPicture, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", heic: "heic", avif: "avif", tiff: "tiff", bmp: "bmp" };
let hasSips: boolean | undefined;
// Set when sips would not run inside the shell sandbox but did outside it, so the sandbox is not tried each time.
let plainOnly = false;

/** Runs sips on files under the workspace's .tmp folder. First inside the Bots' shell sandbox, where it can read
 *  nothing but the workspace; if it cannot run there (it needs system services the sandbox may not give it), then
 *  as itself, on the file this app wrote and no other. */
async function sips(args: string[], worked: (said: string) => boolean): Promise<string | null> {
  if (!plainOnly) {
    // The arguments are numbers, fixed words and names this app made up: nothing in them needs quoting.
    const r = await runSandboxed(`${SIPS} ${args.join(" ")}`, { network: false, timeoutMs: 30_000 });
    if (r.code === 0 && !r.timedOut && worked(r.output)) return r.output;
  }
  const out = await new Promise<string | null>((resolve) => {
    execFile(SIPS, args, { cwd: workspaceRoot, timeout: 30_000, maxBuffer: 200_000 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
  if (out === null || !worked(out)) return null;
  plainOnly = true;
  return out;
}

/**
 * The picture as a JPEG no longer than `longSide` on its long side, or null when it could not be made (no sips on
 * this computer, or sips could not read it). `size` is the picture's size when it is known already.
 */
export async function toJpeg(bytes: Buffer, kind: ImageType | OtherPicture, longSide: number, quality = 80, size?: { w: number; h: number } | null): Promise<Buffer | null> {
  hasSips ??= fs.existsSync(SIPS);
  if (!hasSips) return null;
  // Hidden, so no chat or Library lists it, and gone again as soon as the picture is read back.
  const dir = path.join(workspaceRoot, ".tmp", "seen"), id = randomUUID();
  const src = path.join(".tmp", "seen", `${id}.${EXT[kind]}`), out = path.join(".tmp", "seen", `${id}-out.jpg`);
  const at = (rel: string) => path.join(workspaceRoot, rel);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(at(src), bytes, { mode: 0o600 });
    if (!size) {
      const said = await sips(["-g", "pixelWidth", "-g", "pixelHeight", src], (t) => /pixelWidth: \d+/.test(t));
      const w = Number(/pixelWidth: (\d+)/.exec(said ?? "")?.[1]), h = Number(/pixelHeight: (\d+)/.exec(said ?? "")?.[1]);
      if (!(w > 0 && h > 0)) return null;
      size = { w, h };
    }
    // -Z is given only for a picture that is too large: it sets the long side, and must not enlarge a small one.
    const fit = Math.max(size.w, size.h) > longSide ? ["-Z", String(longSide)] : [];
    const made = () => { try { return fs.statSync(at(out)).size > 0; } catch { return false; } };
    if (await sips([...fit, "-s", "format", "jpeg", "-s", "formatOptions", String(quality), src, "--out", out], made) === null) return null;
    const jpeg = fs.readFileSync(at(out));
    return sniffImage(jpeg) === "image/jpeg" ? jpeg : null;
  } catch { return null; }
  finally { for (const f of [src, out]) try { fs.rmSync(at(f), { force: true }); } catch {} }
}

/**
 * A picture as a model is shown it, or the reason it is not shown, in words that can be passed on.
 * `hint` names the picture in that reason (its workspace path, say).
 */
export async function forModel(bytes: Buffer, hint = "The picture"): Promise<ImageInput | { skipped: string }> {
  const type = sniffImage(bytes), other = type ? null : otherPicture(bytes);
  if (!type && !other) return { skipped: `${hint} is not a picture (PNG, JPEG, WebP, GIF, HEIC, TIFF, BMP or AVIF).` };
  if (bytes.length > MAX_SOURCE) return { skipped: `${hint} is over 40 MB, too large to look at.` };
  const size = type ? pictureSize(bytes, type) : null;
  const fits = !!size && Math.max(size.w, size.h) <= LONG_SIDE;
  if (type && fits && bytes.length <= SMALL) return { mediaType: type, data: bytes.toString("base64") };
  const jpeg = await toJpeg(bytes, (type ?? other)!, LONG_SIDE, 80, size);
  if (jpeg && jpeg.length <= MOST) return { mediaType: "image/jpeg", data: jpeg.toString("base64") };
  // Not made smaller (this is not a Mac, or sips could not read it): it goes as it is when a model takes it that way.
  if (type && bytes.length <= MOST && (!size || Math.max(size.w, size.h) <= 8000)) return { mediaType: type, data: bytes.toString("base64") };
  return { skipped: type
    ? `${hint} is too large to show as it is (${(bytes.length / 1e6).toFixed(1)} MB${size ? `, ${size.w} by ${size.h} pixels` : ""}), and it could not be made smaller on this computer.`
    : `${hint} is a ${other!.toUpperCase()} picture, which could not be converted on this computer.` };
}

/** The picture at this workspace path as a model is shown it, or the reason it is not. */
export async function fileForModel(rel: string): Promise<ImageInput | { skipped: string }> {
  let p: string, st: fs.Stats | undefined;
  try { p = resolveInWorkspace(rel); st = fs.statSync(p, { throwIfNoEntry: false }); } catch { return { skipped: `${rel} is outside the workspace.` }; }
  if (!st) return { skipped: `There is no file at ${rel} in the workspace.` };
  if (!st.isFile()) return { skipped: `${rel} is a folder, not a picture.` };
  if (st.size > MAX_SOURCE) return { skipped: `${rel} is over 40 MB, too large to look at.` };
  return forModel(fs.readFileSync(p), rel);
}
