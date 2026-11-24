// Decides whether an email really came from the address it claims, using the mailbox provider's own check.
/** True when the mailbox provider's own check says the message really came from `from`'s domain. */
// The name a provider signs its check with is not always under the mail server's own domain.
const KNOWN: [RegExp, RegExp][] = [
  [/(^|\.)gmail\.com$|(^|\.)googlemail\.com$/, /(^|\.)google\.com$/],
  [/(^|\.)outlook\.com$|(^|\.)office365\.com$|(^|\.)hotmail\.com$|(^|\.)live\.com$/, /(^|\.)outlook\.com$|(^|\.)microsoft\.com$/],
  [/(^|\.)fastmail\.com$/, /(^|\.)messagingengine\.com$/],
  [/(^|\.)mail\.me\.com$|(^|\.)icloud\.com$/, /(^|\.)icloud\.com$|(^|\.)apple\.com$/],
];
function trustedServer(authserv: string, mailboxHost: string, override?: string): boolean {
  if (override) return authserv === override.trim().toLowerCase();
  const base = mailboxHost.split(".").slice(-2).join(".");
  if (authserv === base || authserv.endsWith("." + base)) return true;
  return KNOWN.some(([host, signer]) => host.test(mailboxHost) && signer.test(authserv));
}

export function authenticated(headers: Map<string, unknown>, from: string, mailboxHost: string, override?: string): boolean {
  const domain = from.split("@")[1];
  const raw = headers.get("authentication-results");
  const results = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map(String);
  // Only the first header counts, and only if our own provider wrote it: a sender can add fake ones further down.
  const first = results[0] ?? "";
  const authserv = first.split(";")[0].trim().toLowerCase();
  if (!authserv || !trustedServer(authserv, mailboxHost, override)) return false;
  const dkim = new RegExp(`dkim=pass[^;]*header\\.(d|i)=@?([\\w.-]*\\.)?${domain.replace(/\./g, "\\.")}\\b`, "i").test(first);
  const dmarc = new RegExp(`dmarc=pass[^;]*header\\.from=([\\w.-]*\\.)?${domain.replace(/\./g, "\\.")}\\b`, "i").test(first);
  return dkim || dmarc;
}

