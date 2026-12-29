// Every model provider is an adapter behind this one interface.
// History is stored in the provider's own message format ("raw") and replayed unchanged:
// the agent loop never rebuilds it from the normalized transcript the UI shows.

export type ToolSpec = { name: string; description: string; schema: Record<string, unknown> };
export type ToolCall = { id: string; name: string; input: unknown };
// `images`: pictures a step returned for the model to look at (view_image, a look at the browser's page).
export type ToolResult = { id: string; name: string; content: string; isError?: boolean; images?: ImageInput[] };

export type TurnRequest = {
  model: string;
  effort: string;
  system: string;
  tools: ToolSpec[];
  history: unknown[];
  onText: (delta: string) => void;
  onThinking: (delta: string) => void;
  signal: AbortSignal;
};

export type TurnResult = {
  raw: unknown[]; // entries to append to history, in the provider's format
  text: string;
  toolCalls: ToolCall[];
  stop: "end" | "tool_use" | "max_tokens" | "refusal";
  note?: string; // shown to the user, e.g. which fallback model answered
  // Tokens this call used. "input" is what was newly processed; "cached" was read back from the prompt cache.
  // input: tokens read at full price plus any written to the prompt cache (cacheWrite says how many of them);
  // cached: tokens read from the cache.
  usage?: { input: number; output: number; cached: number; cacheWrite?: number };
};

export type ImageInput = { mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; data: string }; // base64

export interface ProviderAdapter {
  userMessage(text: string, images?: ImageInput[]): unknown;
  // One plain question, one plain answer, no tools. Used for reviewing actions before they run.
  complete(req: { model: string; system: string; prompt: string; signal: AbortSignal }): Promise<{ text: string; usage?: TurnResult["usage"] }>;
  toolResults(results: ToolResult[]): unknown[];
  turn(req: TurnRequest): Promise<TurnResult>;
}

export type ProviderRow = { id: string; name: string; kind: string; base_url: string | null };
