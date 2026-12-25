import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { ProviderRow } from "./types.ts";

/** What stands in the chat when a model did not answer. "fix" names the place where it can be put right, for a button. */
export type Problem = { text: string; fix?: "keys" };

// Claude puts its words one level deeper than the others do.
type Told = { message?: unknown; type?: unknown; code?: unknown; error?: { message?: unknown; type?: unknown } } | undefined;

/** A provider's error in plain words: what happened and what to do about it. The raw answer, a line of code to most people,
 *  is never shown; the provider's own sentence is, where it says more than we know. Undefined for an error that is not theirs. */
export function describeProblem(err: unknown, provider: Pick<ProviderRow, "name" | "kind" | "base_url"> & { hasKey: boolean }, model: string): Problem | undefined {
  const who = provider.name.replace(/\s*\(.*\)$/, "").trim() || provider.name;
  const settings = "Settings, Models & keys", none: Problem = { text: `There is no key for ${who} yet. Add one under ${settings}.`, fix: "keys" };
  if (err instanceof Anthropic.APIConnectionError || err instanceof OpenAI.APIConnectionError) {
    const own = /^https?:\/\/(localhost|127\.|\[::1\])/.test(provider.base_url ?? "");
    return { text: own ? `${who} does not answer at ${provider.base_url}. Is it running on this Mac?` : `Could not reach ${who}. Check this Mac's internet connection, then try again.` };
  }
  if (!(err instanceof Anthropic.APIError || err instanceof OpenAI.APIError)) {
    // Claude's own library stops before it asks when there is no key at all.
    if (err instanceof Anthropic.AnthropicError && /api.?key|auth/i.test(err.message)) return none;
    return undefined;
  }
  const status = err.status as number | undefined, body = err.error as Told;
  const words = String(body?.error?.message ?? body?.message ?? "").trim().slice(0, 300);
  const kind = `${body?.error?.type ?? ""} ${body?.type ?? ""} ${body?.code ?? ""}`;
  // Before the others: each service has its own number for an empty account.
  if (status === 402 || /insufficient_quota/.test(kind) || /credit balance|insufficient (funds|credit|balance|quota)|exceeded your current quota/i.test(words))
    return { text: `Your ${who} account has no credit left for this. ${
      // A Claude subscription is another thing: it does not pay for a key.
      provider.kind === "anthropic" ? "Add some in the Claude Console, at platform.claude.com" : `Add some in your account there`}, then try again.` };
  if (status === 401 || (status === 400 && /(incorrect|invalid) api.?key/i.test(words))) return !provider.hasKey ? none : { text: `${who} does not accept the saved key. Put in a new one under ${settings}.`, fix: "keys" };
  if (status === 403) return { text: `${who} does not allow this with the saved key.${words ? ` It says: ${words}` : ""}`, fix: "keys" };
  if (status === 404) return { text: `${who} does not have the model “${model}”. Choose another one in this Bot's details${provider.kind === "anthropic" ? "." : `, or check the address ${provider.base_url}.`}` };
  if (status === 429 || /rate_limit/.test(kind)) return { text: `Your ${who} account has reached its limit for the moment. Wait a minute, then try again.` };
  if (status === 529 || status === 503 || /overloaded/.test(kind)) return { text: `${who} is too busy just now. Wait a minute, then try again.` };
  if (status && status >= 500) return { text: `Something went wrong at ${who} (error ${status}). Wait a minute, then try again.` };
  return { text: `${who} could not answer${words ? `. It says: ${words}` : status ? ` (error ${status}).` : "."}` };
}
