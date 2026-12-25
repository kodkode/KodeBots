// A plain "yes" or "no" typed while a Bot waits for an answer on a card. Without this the message would wait in line
// behind the very card it is meant for, and nothing would happen. Only a message that is nothing but such a word
// counts: "yes, but only the first one" is a message for the Bot. It never means "Always allow".
const YES = new Set(["y", "yes", "yep", "yeah", "ok", "okay", "sure", "allow", "allow it", "allow once", "approve", "approved", "go ahead", "do it", "yes please", "yes go ahead", "כן", "אוקיי", "בסדר", "מאשר", "מאשרת", "אישור"]);
const NO = new Set(["n", "no", "nope", "no thanks", "deny", "don't", "dont", "don't do it", "לא", "לא תודה"]);
const SEND = new Set(["send", "send it", "שלח", "שלחי"]), DROP = new Set(["discard", "discard it"]);

export function yesOrNo(text: string, draft: boolean): "yes" | "no" | null {
  const t = text.trim().toLowerCase().replace(/’/g, "'").replace(/[.!,]+/g, "").replace(/\s+/g, " ");
  if (YES.has(t) || (draft && SEND.has(t))) return "yes";
  return NO.has(t) || (draft && DROP.has(t)) ? "no" : null;
}
