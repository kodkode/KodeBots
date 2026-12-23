import fs from "node:fs";
import path from "node:path";
import { WORKSPACE } from "./db.ts";
import { resolveInWorkspace } from "./sandbox.ts";
import { sniffImage } from "./pictures.ts";
import type { ImageInput } from "./providers/types.ts";

/** True for a file that was sent with a message and is still there: those are the only ones a message may carry. */
export function isUpload(file: string): boolean {
  try {
    const p = resolveInWorkspace(file);
    return p.startsWith(path.join(fs.realpathSync(WORKSPACE), "uploads") + path.sep) && fs.existsSync(p);
  } catch { return false; }
}

/** The small pictures among a message's files, as the model is shown them: up to four, of up to 4 MB each. */
export function imagesIn(files: string[]): ImageInput[] {
  const images: ImageInput[] = [];
  for (const f of files) {
    if (images.length >= 4 || !isUpload(f)) continue;
    const p = resolveInWorkspace(f);
    if (fs.statSync(p).size > 4_000_000) continue;
    const buf = fs.readFileSync(p), type = sniffImage(buf);
    if (type) images.push({ mediaType: type, data: buf.toString("base64") });
  }
  return images;
}
