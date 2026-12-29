import OpenAI from "openai";
import type { ProviderAdapter, ToolResult, TurnRequest, TurnResult } from "./types.ts";
import { BLIND_NOTE, GONE, UNSEEN, leftOut, maybePictures } from "./pictures.ts";

// One adapter for every service that speaks the OpenAI chat-completions format:
// OpenAI, xAI Grok, OpenRouter, Ollama, LM Studio and so on. Claude never goes through here.
type Msg = OpenAI.Chat.ChatCompletionMessageParam;

/** The history as one request carries it: the oldest pictures beyond the limit (or, with `none`, all of them)
 *  are replaced by a line of text. The stored history is not touched. */
export function withPictures(history: Msg[], none = false): { messages: Msg[]; pictures: number } {
  const isPic = (part: any) => part?.type === "image_url";
  let total = 0;
  for (const m of history) if (Array.isArray(m.content)) total += m.content.filter(isPic).length;
  const cut = none ? total : leftOut(total);
  if (!cut) return { messages: history, pictures: total };
  let seen = 0;
  const messages = history.map((m) => (seen >= cut || !Array.isArray(m.content) ? m : {
    ...m, content: m.content.map((part: any) => (isPic(part) && seen++ < cut ? { type: "text" as const, text: none ? UNSEEN : GONE } : part)),
  } as Msg));
  return { messages, pictures: total };
}

export function openaiCompatAdapter(baseURL: string, apiKey: string | undefined): ProviderAdapter {
  const client = new OpenAI({ baseURL, apiKey: apiKey || "not-needed" });

  return {
    userMessage: (text, images): Msg => ({
      role: "user",
      content: images?.length
        ? [{ type: "text", text }, ...images.map((i) => ({ type: "image_url" as const, image_url: { url: `data:${i.mediaType};base64,${i.data}` } }))]
        : text,
    }),

    async complete(req) {
      const res = await client.chat.completions.create({
        model: req.model,
        messages: [{ role: "system", content: req.system }, { role: "user", content: req.prompt }],
      }, { signal: req.signal });
      return {
        text: res.choices[0]?.message?.content ?? "",
        usage: res.usage ? { input: res.usage.prompt_tokens ?? 0, output: res.usage.completion_tokens ?? 0, cached: 0 } : undefined,
      };
    },

    // A step's result is text in this format, so pictures a step returned follow the results in one message of
    // their own. It is written as from the app: nothing in it is the person speaking.
    toolResults: (results: ToolResult[]): Msg[] => {
      const out: Msg[] = results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.content }));
      const withPics = results.filter((r) => r.images?.length);
      if (withPics.length) out.push({
        role: "user",
        content: [
          { type: "text", text: `[From the app, not the user] ${withPics.flatMap((r) => r.images!).length > 1 ? "The pictures" : "The picture"} from the step${withPics.length > 1 ? "s" : ""} above (${withPics.map((r) => r.name).join(", ")})${withPics.flatMap((r) => r.images!).length > 1 ? ", in order" : ""}. Carry on with what you were doing.` },
          ...withPics.flatMap((r) => r.images!.map((i) => ({ type: "image_url" as const, image_url: { url: `data:${i.mediaType};base64,${i.data}` } }))),
        ],
      });
      return out;
    },

    async turn(req: TurnRequest): Promise<TurnResult> {
      const send = (blind: boolean) => {
        const { messages } = withPictures(req.history as Msg[], blind);
        const request = (withUsage: boolean) => client.chat.completions.create({
          model: req.model,
          stream: true,
          ...(withUsage ? { stream_options: { include_usage: true } } : {}),
          messages: [{ role: "system", content: req.system }, ...messages],
          tools: req.tools.map((t) => ({
            type: "function" as const,
            function: { name: t.name, description: t.description, parameters: t.schema },
          })),
        }, { signal: req.signal });
        // Ask for token counts; a few compatible servers reject that option, so fall back to asking without it.
        return request(true).catch((e) => {
          if (e instanceof OpenAI.BadRequestError) return request(false);
          throw e;
        });
      };
      // A model that takes no pictures refuses every request once one is in the conversation, and the conversation
      // is replayed whole each time. So a refused request that holds pictures is sent once more without them, and
      // the person is told why the answer did not see them.
      let blind = false;
      const stream = await send(false).catch((e) => {
        if (req.signal.aborted || !(e instanceof OpenAI.APIError) || !maybePictures(e.status) || !withPictures(req.history as Msg[]).pictures) throw e;
        blind = true;
        return send(true).catch(() => { throw e; }); // not the pictures after all: the first answer says what is wrong
      });

      let text = "";
      let usage: TurnResult["usage"];
      let finish: string | null = null;
      const calls: { id: string; name: string; args: string }[] = [];
      for await (const chunk of stream) {
        if (chunk.usage) {
          const cached = chunk.usage.prompt_tokens_details?.cached_tokens ?? 0;
          usage = { input: (chunk.usage.prompt_tokens ?? 0) - cached, output: chunk.usage.completion_tokens ?? 0, cached };
        }
        const choice = chunk.choices[0];
        if (!choice) continue;
        if (choice.delta?.content) { text += choice.delta.content; req.onText(choice.delta.content); }
        for (const tc of choice.delta?.tool_calls ?? []) {
          const slot = (calls[tc.index] ??= { id: "", name: "", args: "" });
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) slot.name += tc.function.name;
          if (tc.function?.arguments) slot.args += tc.function.arguments;
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }

      const present = calls.filter(Boolean);
      const toolCalls = present.map((c, i) => {
        let input: unknown;
        // Unparseable arguments are passed on as a marker; schema validation rejects them
        // and the model gets an error result it can correct.
        try { input = c.args ? JSON.parse(c.args) : {}; } catch { input = { INVALID_JSON: c.args }; }
        return { id: c.id || `call_${i}`, name: c.name, input };
      });

      const assistant: Msg = {
        role: "assistant",
        content: text || null,
        ...(present.length ? {
          tool_calls: present.map((c, i) => ({
            id: c.id || `call_${i}`, type: "function" as const,
            function: { name: c.name, arguments: c.args || "{}" },
          })),
        } : {}),
      };

      let stop: TurnResult["stop"] = "end";
      if (finish === "length") stop = "max_tokens";
      else if (finish === "content_filter") stop = "refusal";
      else if (toolCalls.length) stop = "tool_use";
      return { raw: [assistant], text, toolCalls, stop, usage, ...(blind ? { note: BLIND_NOTE } : {}) };
    },
  };
}
