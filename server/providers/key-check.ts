import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";

/** What a provider says about a key: it takes it, it refuses it, or it could not be asked. */
export type KeyAnswer = "works" | "refused" | "unknown";

// Asked once, with no second try: someone is waiting beside the Save button.
const once = { timeout: 8000, maxRetries: 0 };

/** Asks the provider itself whether it takes a key, before the key is saved. Nothing is charged: no model is run.
 *  Only a plain "this key is wrong" counts as refused. No connection, a busy service, one without a list of models, or a key
 *  that may not read that list says nothing about whether the key can be used, so such a key can still be saved. */
export async function checkKey(p: { kind: string; base_url: string | null }, key: string): Promise<KeyAnswer> {
  try {
    if (p.kind === "anthropic") { await new Anthropic({ apiKey: key }).models.list({ limit: 1 }, once); return "works"; }
    if (p.kind !== "openai-compat" || !p.base_url) return "unknown";
    const client = new OpenAI({ baseURL: p.base_url, apiKey: key });
    // OpenRouter shows its models to anyone, so that list says nothing about the key. It has an address that does.
    if (new URL(p.base_url).hostname === "openrouter.ai") { await client.get("/key", once); return "works"; }
    await client.models.list(once);
    // Others may show their list to anyone too. Only one that turns away a made-up key has really looked at this one.
    return (await turnsAway(p.base_url)) ? "works" : "unknown";
  } catch (err) { return refuses(err) ? "refused" : "unknown"; }
}

async function turnsAway(baseURL: string) {
  try { await new OpenAI({ baseURL, apiKey: "not-a-key" }).models.list(once); return false; } catch (err) { return refuses(err); }
}

function refuses(err: unknown) {
  if (err instanceof Anthropic.AuthenticationError) return true;
  // A key made for some uses only is a good key, though it may not list the models.
  if (err instanceof OpenAI.AuthenticationError) return !/scope|permission/i.test(err.message);
  // Some services answer 400 to a wrong key and say so in words.
  return err instanceof OpenAI.BadRequestError && /(incorrect|invalid) api.?key/i.test(err.message);
}
