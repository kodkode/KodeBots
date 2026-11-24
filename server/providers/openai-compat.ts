import OpenAI from "openai";
import type { ProviderAdapter, ToolResult, TurnRequest, TurnResult } from "./types.ts";

// One adapter for every service that speaks the OpenAI chat-completions format:
// OpenAI, xAI Grok, OpenRouter, Ollama, LM Studio and so on. Claude never goes through here.
type Msg = OpenAI.Chat.ChatCompletionMessageParam;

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

    toolResults: (results: ToolResult[]): Msg[] =>
      results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.content })),

    async turn(req: TurnRequest): Promise<TurnResult> {
      const request = (withUsage: boolean) => client.chat.completions.create({
        model: req.model,
        stream: true,
        ...(withUsage ? { stream_options: { include_usage: true } } : {}),
        messages: [{ role: "system", content: req.system }, ...(req.history as Msg[])],
        tools: req.tools.map((t) => ({
          type: "function" as const,
          function: { name: t.name, description: t.description, parameters: t.schema },
        })),
      }, { signal: req.signal });
      // Ask for token counts; a few compatible servers reject that option, so fall back to asking without it.
      const stream = await request(true).catch((e) => {
        if (e instanceof OpenAI.BadRequestError) return request(false);
        throw e;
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
      return { raw: [assistant], text, toolCalls, stop, usage };
    },
  };
}

export function describeOpenAIError(err: unknown): string | undefined {
  if (err instanceof OpenAI.AuthenticationError) return "The provider rejected the API key. Check it under Models & keys.";
  if (err instanceof OpenAI.RateLimitError) return "Provider rate limit reached. Try again shortly.";
  if (err instanceof OpenAI.NotFoundError) return `Provider returned 404: ${err.message}. Check the model name and base URL.`;
  if (err instanceof OpenAI.APIConnectionError) return "Could not reach the provider. Check the base URL and that the service is running.";
  if (err instanceof OpenAI.APIError) return `Provider error ${err.status ?? ""}: ${err.message}`;
}
