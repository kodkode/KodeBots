/** Why something could not be reached, as the end of a sentence ("Could not reach Telegram: …"). The computer's own words for
 *  it ("getaddrinfo ENOTFOUND", "fetch failed") tell most people nothing. Undefined when it was not a matter of reaching it. */
export function whyNot(err: unknown): string | undefined {
  // Node puts the real reason one or two levels down, and several of them side by side when it tried several addresses.
  const seen: any[] = [];
  for (let e: any = err; e && seen.length < 5; e = e.cause ?? e.errors?.[0]) seen.push(e);
  const code = String(seen.map((e) => e.code).filter((c) => typeof c === "string").pop() ?? ""), said = seen.map((e) => String(e.message ?? "")).join(" ");
  const spawn = seen.find((e) => String(e.syscall ?? "").startsWith("spawn"));
  if (spawn) return code === "ENOENT" ? `the program “${spawn.path ?? "it needs"}” is not on this Mac` : `the program “${spawn.path ?? "it needs"}” could not be started`;
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return "there is no server by that name, or this Mac is offline";
  if (/ECONNREFUSED/.test(code)) return "nothing answers at that address";
  if (/ETIMEDOUT|TIMEOUT|EHOSTUNREACH|ENETUNREACH/i.test(code) || seen.some((e) => e.name === "TimeoutError")) return "it did not answer in time";
  if (/CERT|SELF_SIGNED|ERR_TLS|UNABLE_TO_VERIFY/.test(code)) return "its security certificate is not valid";
  if (/ERR_SSL|EPROTO/.test(code)) return "it does not speak a secure connection there; check the port";
  if (/ECONNRESET|EPIPE|UND_ERR_SOCKET|NoConnection|EConnectionClosed/.test(code)) return "the connection was cut off";
  if (/fetch failed/.test(said)) return "there is no connection to it";
  return undefined;
}
