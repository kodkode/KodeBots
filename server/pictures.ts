// Pictures in a conversation. When a Bot's step saves or downloads an image into the workspace, or its reply
// names one that is there, the chat shows it. The server decides which, and stores the workspace paths on the
// chat item as `pics`; the Mac's interface and the phone app only ever load those, through the files route that
// serves a workspace image's bytes. Nothing a message links to on the internet is ever loaded: a web page a Bot
// read must not be able to make the app fetch an address of its choosing.
import fs from "node:fs";
import path from "node:path";
import { resolveInWorkspace, workspaceRoot } from "./sandbox.ts";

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
