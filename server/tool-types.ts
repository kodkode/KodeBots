import type { z } from "zod";
import type { ImageInput } from "./providers/types.ts";

export type BotRow = {
  id: string; name: string; color: string; job: string; provider_id: string; model: string;
  effort: string; network: number; browser: number; created: number;
  pinned: number; hidden: number; section: string; shape: string; avatar: number; is_primary: number;
  notifications: number; auto_review: number; read_at: number; label: string; timezone: string;
};

// What a tool asks permission for. `rule`, when present, is what "Always allow" would save.
// `review: false` keeps the request away from Auto Review: the user always sees the card.
// `draft` turns the card into an editable draft of an outgoing message: the user can change the fields marked
// editable before choosing Send, and what they changed comes back in `edits` (set before `approve` resolves).
// `app` names the app a draft goes out through; the card shows it at its top.
export type DraftField = { key: string; label: string; value: string; long: boolean; editable: boolean };
export type ApprovalRequest = {
  title: string; summary: string; rule?: { kind: string; pattern: string }; review?: boolean;
  draft?: DraftField[]; edits?: Record<string, string>; app?: string;
  /** Allowed on the Mac only: a paired phone sees the card and can deny it, never allow it. */
  macOnly?: boolean;
  /** The Page a draft was saved as, when the user kept it instead of sending it. */
  saved?: string;
};
/** "saved": a draft the user kept as a Page instead of sending it (only a card with a draft can end this way). */
export type Decision = "once" | "always" | "deny" | "expired" | "saved";

export type Ctx = {
  bot: BotRow;
  signal: AbortSignal;
  approve: (req: ApprovalRequest) => Promise<Decision>;
  grants: Set<string>; // "Allow once" answers that last for the current run
  origin: "chat" | "routine" | "webhook" | "bot"; // who started this run
  convId: string;
  inGroup: boolean; // this run is the Bot's turn in a group chat
  // Shows a Secure Form in chat and resolves with what the user typed, or null if they cancelled.
  // The values are never written to chat history or shown to a model.
  secureForm: (req: { site: string; fields: ("username" | "password")[] }) => Promise<{ username?: string; password?: string; save: boolean } | null>;
  // Asks a paired iPhone that has the app open to do something with its own apps, and resolves with what it said.
  // Rejects when this is not the user's own chat, no phone answers, or the phone could not do it.
  phone: (req: { app: string; action: string; args: Record<string, unknown> }) => Promise<string>;
  // Puts a message from the Bot into its chat now (a voice memo, say).
  post: (kind: string, data: unknown) => void;
};

export type Tool<S extends z.ZodType> = {
  name: string;
  description: string;
  input: S;
  // Return a request to show an approval card before the tool runs; null or absent runs it directly.
  gate?: (input: z.infer<S>) => ApprovalRequest | null;
  summarize: (input: z.infer<S>) => string;
  // What the model is told. A step that has pictures for the model to look at returns them beside its text.
  run: (input: z.infer<S>, ctx: Ctx) => Promise<string | Seen>;
};
/** A step's result with pictures the model is shown. The chat keeps only the text. */
export type Seen = { text: string; images: ImageInput[] };
export const tool = <S extends z.ZodType>(t: Tool<S>) => t;

export const DENIED = "The user denied this action. Do not retry it or work around it.";
export const SAVED = (page: string) =>
  `The user saved this as a draft instead of sending it: it was NOT sent. It is kept as the Page "${page}", with any changes they made. ` +
  "Do not send it again or work around it; wait until the user asks.";
export const EXPIRED = "Approval expired: the user did not respond within 30 minutes. This step was not run.";
