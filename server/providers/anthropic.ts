import Anthropic from "@anthropic-ai/sdk";
import type { ImageInput, ProviderAdapter, ToolResult, TurnRequest, TurnResult } from "./types.ts";
import { GONE, UNSEEN, leftOut, maybePictures } from "./pictures.ts";

type Msg = Anthropic.Beta.BetaMessageParam;

const picture = (i: ImageInput) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType, data: i.data } });

/** The history as one request carries it: the oldest pictures beyond the limit (or, with `none`, all of them)
 *  are replaced by a line of text. Pictures sit in a user message, or inside a step's result. The stored history is not touched. */
export function withPictures(history: Msg[], none = false): { messages: Msg[]; pictures: number } {
  const isPic = (b: any) => b?.type === "image";
  const inside = (b: any): any[] => (b?.type === "tool_result" && Array.isArray(b.content) ? b.content : []);
  let total = 0;
  for (const m of history) if (Array.isArray(m.content)) for (const b of m.content) total += isPic(b) ? 1 : inside(b).filter(isPic).length;
  const cut = none ? total : leftOut(total);
  if (!cut) return { messages: history, pictures: total };
  let seen = 0;
  const swap = (b: any) => (isPic(b) && seen++ < cut ? { type: "text" as const, text: none ? UNSEEN : GONE } : b);
  const messages = history.map((m) => (seen >= cut || !Array.isArray(m.content) ? m : {
    ...m, content: m.content.map((b: any) => (inside(b).length ? { ...b, content: b.content.map(swap) } : swap(b))),
  } as Msg));
  return { messages, pictures: total };
}

// Models that take the server-side refusal fallback ("default" routing).
const FALLBACK_MODELS = /claude-(fable-5-[12]|opus-5-[56]|opus-5$|sonnet-5-[56])/;
// Older models that use neither adaptive thinking nor the effort setting.
const LEGACY = /haiku-4-5|sonnet-4-5|opus-4-5/;

export function anthropicAdapter(apiKey: string | undefined): ProviderAdapter {
  // With no stored key the SDK resolves credentials from the environment (ANTHROPIC_API_KEY etc.).
  const client = apiKey ? new Anthropic({ apiKey }) : new Anthropic();

  return {
    userMessage: (text, images): Msg => ({
      role: "user",
      content: images?.length
        ? [...images.map(picture), { type: "text" as const, text }]
        : text,
    }),

    async complete(req) {
      const message = await client.messages.create({
        model: req.model, max_tokens: 2000, system: req.system,
        messages: [{ role: "user", content: req.prompt }],
        ...(LEGACY.test(req.model) ? {} : { output_config: { effort: "low" as const } }),
      }, { signal: req.signal });
      return {
        text: message.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.TextBlock).text).join(""),
        usage: { input: message.usage.input_tokens ?? 0, output: message.usage.output_tokens ?? 0, cached: 0 },
      };
    },

    // All results of one assistant turn go back in a single user message. A step's pictures go inside its result.
    toolResults: (results: ToolResult[]): Msg[] => [{
      role: "user",
      content: results.map((r) => ({
        type: "tool_result" as const, tool_use_id: r.id, is_error: r.isError || undefined,
        content: r.images?.length ? [{ type: "text" as const, text: r.content }, ...r.images.map(picture)] : r.content,
      })),
    }],

    async turn(req: TurnRequest): Promise<TurnResult> {
      const legacy = LEGACY.test(req.model);
      const useFallback = FALLBACK_MODELS.test(req.model);
      const betas: string[] = [];
      if (useFallback) betas.push("server-side-fallback-2026-07-01");

      // Set when the service refused the request and it holds pictures: it is sent once more without them, so a
      // picture the service will not take (too many, too large) cannot stop the conversation for good.
      let blind = false;
      for (let attempt = 0; ; attempt++) {
        const { messages, pictures } = withPictures(req.history as Msg[], blind);
        const stream = client.beta.messages.stream({
          model: req.model,
          max_tokens: 64000,
          // System prompt and tool list are frozen per conversation, so the prefix stays
          // byte-identical: required for replayed thinking blocks, and it keeps the cache warm.
          system: req.system,
          tools: req.tools.map((t) => ({
            name: t.name, description: t.description, eager_input_streaming: true,
            input_schema: t.schema as Anthropic.Beta.BetaTool.InputSchema,
          })),
          messages,
          cache_control: { type: "ephemeral" },
          ...(legacy ? {} : {
            thinking: { type: "adaptive" as const, display: "summarized" as const },
            output_config: { effort: req.effort as "low" | "medium" | "high" | "xhigh" | "max" },
          }),
          ...(useFallback ? { fallbacks: "default" as const } : {}),
          ...(betas.length ? { betas } : {}),
        }, { signal: req.signal });

        stream.on("text", (d) => req.onText(d));
        stream.on("thinking", (d) => req.onThinking(d));

        let message: Anthropic.Beta.BetaMessage;
        try {
          message = await stream.finalMessage();
        } catch (err) {
          // API errors (auth, rate limit, bad request) and user aborts go straight up. What is left is
          // a tool input the SDK could not parse or a dropped connection: re-issue the turn, twice at most.
          if (!blind && pictures && !req.signal.aborted && err instanceof Anthropic.APIError && maybePictures(err.status) && (err.status === 413 || /image|picture|media/i.test(err.message))) {
            blind = true;
            continue;
          }
          if (err instanceof Anthropic.APIError || req.signal.aborted || attempt >= 2) throw err;
          continue;
        }

        const text = message.content.filter((b) => b.type === "text").map((b) => (b as any).text).join("");
        const toolCalls = message.content
          .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
          .map((b) => ({ id: b.id, name: b.name, input: b.input }));
        const fallback = message.content.find((b) => (b as any).type === "fallback") as any;

        let stop: TurnResult["stop"] = "end";
        if (message.stop_reason === "refusal") stop = "refusal";
        else if (message.stop_reason === "max_tokens") stop = "max_tokens";
        else if (toolCalls.length) stop = "tool_use";

        return {
          // The assistant content goes back verbatim: thinking blocks, tool_use ids, fallback blocks.
          raw: [{ role: "assistant", content: message.content }],
          text, toolCalls, stop,
          usage: {
            input: (message.usage.input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
            output: message.usage.output_tokens ?? 0,
            cached: message.usage.cache_read_input_tokens ?? 0,
            cacheWrite: message.usage.cache_creation_input_tokens ?? 0,
          },
          note: [fallback ? `${fallback.from?.model} declined; ${fallback.to?.model} continued this turn.` : "",
            blind ? "The model's service did not accept the pictures in this conversation, so this was answered without them. Send a picture again, or ask for it to be looked at again, if it is needed." : ""].filter(Boolean).join(" ") || undefined,
        };
      }
    },
  };
}
