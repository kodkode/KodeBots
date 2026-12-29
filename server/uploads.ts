import fs from "node:fs";
import path from "node:path";
import { WORKSPACE } from "./db.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { fileForModel, isPicture, otherPicture, sniffImage, toJpeg, type ImageType } from "./pictures.ts";
import type { ImageInput } from "./providers/types.ts";

const EXT: Record<ImageType, RegExp> = { "image/png": /\.png$/i, "image/jpeg": /\.jpe?g$/i, "image/webp": /\.webp$/i, "image/gif": /\.gif$/i };
const NAME: Record<ImageType, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };

/** A file sent with a message lands in the workspace's uploads folder, under a name that cannot collide. */
export async function saveUploadBytes(name: string, buf: Buffer): Promise<{ path: string; name: string; size: number; image: boolean }> {
  name = path.basename(name || "file").replace(/[^\w. -]/g, "_").slice(0, 100) || "file";
  // A photo in the iPhone's own format (what Photos on a Mac hands over) is kept as a JPEG: no chat can show a
  // HEIC, and the tools a Bot has read a JPEG everywhere. Where it cannot be converted it is kept as it came.
  if (otherPicture(buf) === "heic") {
    const jpeg = await toJpeg(buf, "heic", 4096, 85);
    if (jpeg) { buf = jpeg; name = name.replace(/\.(heic|heif)$/i, "") + ".jpg"; }
  }
  // The chat decides by the name whether to show a picture, so a picture is given the ending its bytes call for.
  const type = sniffImage(buf);
  if (type && !EXT[type].test(name)) name = name.replace(/\.jfif$/i, "").slice(0, 95) + NAME[type];
  const rel = path.join("uploads", `${Date.now().toString(36)}-${name}`);
  const target = resolveInWorkspace(rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
  return { path: rel, name, size: buf.length, image: !!type };
}

/** True for a file that was sent with a message and is still there: those are the only ones a message may carry. */
export function isUpload(file: string): boolean {
  try {
    const p = resolveInWorkspace(file);
    return p.startsWith(path.join(fs.realpathSync(WORKSPACE), "uploads") + path.sep) && fs.existsSync(p);
  } catch { return false; }
}

/** The most pictures shown to the model with one message. The rest stay in the workspace, to look at with view_image. */
export const MAX_SHOWN = 8;

/**
 * The pictures among a message's files as the model is shown them (see pictures.ts), and a note for the message's
 * text that says which were shown and, for every one that was not, why. A picture is never left out silently:
 * a model that is told nothing answers that it "cannot see the image".
 */
export async function picturesFor(files: string[]): Promise<{ images: ImageInput[]; note: string }> {
  const images: ImageInput[] = [], shown: string[] = [], later: string[] = [], lines: string[] = [];
  for (const f of files) {
    try {
      const p = resolveInWorkspace(f);
      if (!fs.statSync(p).isFile()) continue;
      const head = Buffer.alloc(32), fd = fs.openSync(p, "r");
      let n = 0;
      try { n = fs.readSync(fd, head, 0, 32, 0); } finally { fs.closeSync(fd); }
      // A BMP is told by its length too, so it is judged from the whole file in forModel; its two letters do here.
      if (!isPicture(head.subarray(0, n)) && !(head[0] === 0x42 && head[1] === 0x4d && /\.bmp$/i.test(f))) continue;
    } catch { continue; } // not there any more, or not in the workspace: the message's own line about its files stands
    if (images.length >= MAX_SHOWN) { later.push(f); continue; }
    const made = await fileForModel(f);
    if ("skipped" in made) lines.push(`[A picture was NOT shown to you: ${made.skipped} Say so if the answer depends on it.]`);
    else { images.push(made); shown.push(f); }
  }
  if (shown.length && (files.length > 1 || lines.length)) lines.unshift(`[Shown to you as pictures with this message, in this order: ${shown.join(", ")}]`);
  if (later.length) lines.push(`[Only the first ${MAX_SHOWN} pictures are shown with a message. Not shown, but in the workspace: ${later.join(", ")}. Look at any of them with view_image.]`);
  return { images, note: lines.join("\n") };
}
