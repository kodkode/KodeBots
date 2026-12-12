// Pictures a Bot makes when asked (the create_image tool), as Grok Bot does.
// The picture is made by an image model at OpenRouter, with the OpenRouter key saved under Models & keys, and is
// saved into the workspace under images/. The chat shows it the way it shows any picture a step saved there
// (pictures.ts), so it is in the conversation and in the Library with nothing new for the apps to draw.
// Rules:
// - A card every time unless the user chose "Always allow" on the Mac. Auto Review never answers it: each picture
//   costs money, and its description (and any pictures to build on) goes to a company other than the Bot's model.
// - Nothing is fetched from an address the service sends back: the picture is asked for as bytes in the answer
//   (see pictures.ts for why). Only PNG, JPEG and WebP are kept, judged by their first bytes, and none larger
//   than a chat shows.
// - What the service says it cost is recorded against the Bot and counts toward the daily cap.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { get, getKey, getSetting, setSetting } from "./db.ts";
import { chargeDollars, overCap } from "./costs.ts";
import { resolveInWorkspace, workspaceRoot } from "./sandbox.ts";
import { MAX_PICTURE, sniffImage } from "./pictures.ts";
import { DENIED, EXPIRED, tool } from "./tool-types.ts";

const PROVIDER = "openrouter";
/** Used until another is chosen under Settings, Models & keys. */
export const DEFAULT_IMAGE_MODEL = "google/gemini-3.1-flash-image";
const MODEL_ID = /^[\w.:/-]{1,120}$/;
const SHAPES = { square: "1:1", wide: "16:9", tall: "9:16", landscape: "4:3", portrait: "3:4" } as const;
const MAX_PER_RUN = 4, MAX_REFERENCES = 4, MAX_REFERENCE_BYTES = 8 * 1024 * 1024;

/** Where pictures are asked for. `BOTCLAW_IMAGES` points tests at a stand-in instead of the real service. */
const base = () => (process.env.BOTCLAW_IMAGES || get<{ base_url: string | null }>("SELECT base_url FROM providers WHERE id = ?", PROVIDER)?.base_url || "https://openrouter.ai/api/v1").replace(/\/+$/, "");

/** "off", or the image model in use. */
export function imageModel(): string {
  const chosen = getSetting("image_model");
  return chosen === "off" ? "off" : MODEL_ID.test(chosen) ? chosen : DEFAULT_IMAGE_MODEL;
}
export function setImageModel(model: string) {
  if (model !== "off" && !MODEL_ID.test(model)) throw new Error("That is not a model name.");
  setSetting("image_model", model);
}

let catalogue: { at: number; models: { id: string; name: string }[] } | null = null;
/** The image models OpenRouter offers, for the picker in Settings. Its list is public; an hour-old copy is fine. */
export async function imageModels(): Promise<{ id: string; name: string }[]> {
  if (catalogue && Date.now() - catalogue.at < 3_600_000) return catalogue.models;
  try {
    const res = await fetch(`${base()}/images/models`, { signal: AbortSignal.timeout(10_000) });
    const data = (await res.json() as { data?: { id?: unknown; name?: unknown }[] }).data ?? [];
    const models = data.filter((m) => typeof m.id === "string" && MODEL_ID.test(m.id)).map((m) => ({ id: m.id as string, name: String(m.name ?? m.id).slice(0, 80) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (models.length) catalogue = { at: Date.now(), models };
    return models;
  } catch { return catalogue?.models ?? []; }
}

/** What Settings shows: whether pictures can be made, and with which model. */
export const imageSettings = async () => ({ hasKey: !!getKey(PROVIDER), model: imageModel(), fallback: DEFAULT_IMAGE_MODEL, models: await imageModels() });

const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
/** PNG, JPEG or WebP, by its first bytes; anything else (an SVG, a GIF, a web page) is null. */
const kindOf = (bytes: Buffer) => { const type = sniffImage(bytes); return type && type !== "image/gif" ? type : null; };

/** A picture in the workspace to build on, as the service takes it. */
function reference(rel: string): { type: "image_url"; image_url: { url: string } } {
  const p = resolveInWorkspace(rel);
  const st = fs.statSync(p, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new Error(`There is no file at ${rel} in the workspace.`);
  if (st.size > MAX_REFERENCE_BYTES) throw new Error(`${rel} is over 8 MB, too large to build on.`);
  const bytes = fs.readFileSync(p), kind = kindOf(bytes);
  if (!kind) throw new Error(`${rel} is not a PNG, JPEG or WebP picture.`);
  return { type: "image_url", image_url: { url: `data:${kind};base64,${bytes.toString("base64")}` } };
}

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "picture";

/** What went wrong, in words for the Bot to pass on. Nothing is charged for a picture that was not made. */
function problem(status: number, message: string): string {
  const said = message ? ` The service said: ${message.slice(0, 300)}` : "";
  if (status === 401) return "The OpenRouter key was not accepted. Tell the person to check it under Settings, Models & keys on the Mac." + said;
  if (status === 402) return "The OpenRouter account has no credit left for this, or the key's limit is reached. Tell the person; nothing was charged." + said;
  if (status === 403) return "The image service refused this request (the account, the key's limits, or its content rules). Nothing was charged." + said;
  if (status === 400) return "The image service did not accept this request. If it names a content rule, describe the subject in other words without names of real people, brands or characters; if it names the model, tell the person to pick another image model under Settings, Models & keys on the Mac." + said;
  if (status === 404) return "The image model is not available. Tell the person to pick another under Settings, Models & keys on the Mac." + said;
  if (status === 429) return "The image service is busy. Ask the person to try again in a moment." + said;
  return `The picture was not made (the image service answered ${status}); nothing was charged. It can be tried again in a moment.` + said;
}

export const IMAGE_TOOLS = [
  tool({
    name: "create_image",
    description:
      "Create a picture from a description, and put it in the chat. Use it only when the person asks for a picture, " +
      "an illustration or an image. It is not for charts, plots, tables or anything that needs exact text or numbers: " +
      "make a Page for those. To show what a real person, place or product looks like, find a real photo instead. " +
      "The person approves each picture first, because it costs money and the description goes to an image service. " +
      "The picture is saved in the workspace under images/ and shown in the chat: do not send it again with send_file, " +
      "and do not describe it at length afterwards.",
    input: z.object({
      prompt: z.string().trim().min(3).max(4000).describe("What the picture should show: subject, setting, style, mood. Write it out in full; the image model sees only this text and the references."),
      shape: z.enum(["square", "wide", "tall", "landscape", "portrait"]).default("square").describe("square is 1:1, wide 16:9, tall 9:16, landscape 4:3, portrait 3:4"),
      references: z.array(z.string().min(1).max(400)).max(MAX_REFERENCES).default([]).describe("Workspace paths of pictures to build on or edit (PNG, JPEG or WebP). Pictures the person sent are under uploads/."),
      name: z.string().trim().max(60).default("").describe("Optional: a few words to name the file by"),
    }),
    summarize: (i) => i.prompt,
    run: async (i, ctx) => {
      // Said before the card, so nobody is asked to approve something that will not happen.
      const model = imageModel();
      if (model === "off") throw new Error("Making pictures is switched off on this Mac (Settings, Models & keys). Tell the person; do not work around it.");
      if (!getKey(PROVIDER) && !process.env.BOTCLAW_IMAGES) throw new Error("Pictures cannot be made yet: no OpenRouter key is saved. Tell the person to add one under Settings, Models & keys on the Mac.");
      if (overCap()) throw new Error("Today's spending cap is reached, so no picture was made. Tell the person.");
      const made = [...ctx.grants].filter((g) => g.startsWith("picture#")).length;
      if (made >= MAX_PER_RUN) throw new Error(`This run has already made ${MAX_PER_RUN} pictures, the most for one run. Ask the person before making more.`);
      const references = i.references.map(reference);

      const decision = await ctx.approve({
        title: "create a picture",
        summary: [`${i.prompt}`, `Shape: ${i.shape} (${SHAPES[i.shape]})`, ...(i.references.length ? [`Builds on: ${i.references.join(", ")}`] : []),
          `Made by ${model} at OpenRouter: the description${i.references.length ? " and those pictures go" : " goes"} there, and the picture is charged to your OpenRouter account.`].join("\n"),
        rule: { kind: "image", pattern: "create" }, review: false,
      });
      if (decision === "deny") throw new Error(DENIED);
      if (decision === "expired") throw new Error(EXPIRED);

      let res: Response;
      try {
        res = await fetch(`${base()}/images`, {
          method: "POST",
          headers: { authorization: `Bearer ${getKey(PROVIDER) ?? ""}`, "content-type": "application/json" },
          body: JSON.stringify({ model, prompt: i.prompt, n: 1, aspect_ratio: SHAPES[i.shape], response_format: "b64_json", ...(references.length ? { input_references: references } : {}) }),
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(240_000)]),
        });
      } catch (err) {
        if (ctx.signal.aborted) throw err;
        throw new Error("The image service did not answer in time. Whether a picture was charged is not known; tell the person, and do not try again without asking.");
      }
      const answer = await res.json().catch(() => null) as { data?: { b64_json?: unknown }[]; usage?: { cost?: unknown }; error?: { message?: unknown } } | null;
      if (!res.ok) throw new Error(problem(res.status, typeof answer?.error?.message === "string" ? answer.error.message : ""));

      // The service has charged for it by now, whatever happens to the bytes below.
      const cost = typeof answer?.usage?.cost === "number" ? answer.usage.cost : 0;
      chargeDollars(ctx.bot.id, cost);
      ctx.grants.add(`picture#${made + 1}`);
      const b64 = answer?.data?.[0]?.b64_json;
      if (typeof b64 !== "string" || !b64) throw new Error("The image service answered without a picture. Tell the person; it may have been charged.");
      const bytes = Buffer.from(b64, "base64"), kind = kindOf(bytes);
      if (!kind) throw new Error("The image service sent something that is not a PNG, JPEG or WebP picture, so it was not kept. Tell the person.");
      if (bytes.length > MAX_PICTURE) throw new Error("The picture that came back is over 15 MB, too large to show, so it was not kept. Tell the person.");

      const dir = resolveInWorkspace("images");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${slug(i.name || i.prompt)}-${Date.now().toString(36)}.${EXT[kind]}`);
      fs.writeFileSync(file, bytes, { flag: "wx" });
      const rel = path.relative(fs.realpathSync(workspaceRoot), fs.realpathSync(file));
      // Naming the file here is what puts it in the chat: a step's result that names a picture it just saved shows it.
      return `Created ${rel} and put it in the chat${cost ? ` (it cost $${cost.toFixed(cost < 0.1 ? 3 : 2)})` : ""}. Do not send it again.`;
    },
  }),
];
