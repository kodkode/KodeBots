import { simpleParser, type ParsedMail } from "mailparser";

// Turning HTML into words takes longer and longer as it grows (a 2 MB mail made to be slow held the whole server
// for over ten seconds), and a Bot is shown at most 20,000 characters of a mail. So of a very long one only the start
// is turned into words. Links in plain text are not looked for either: nothing here shows a mail as a page.
const LONGEST = 200_000;
const options = { maxHtmlLengthToParse: LONGEST, skipTextToHtml: true, skipImageLinks: true };

/** The page without its style sheets, which some mail programs put first and make very long. Reads through once. */
function withoutStyles(html: string): string {
  const open = /<style\b/gi, close = /<\/style\s*>/gi;
  let out = "", at = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    close.lastIndex = m.index;
    const end = close.exec(html);
    if (!end) break;
    out += html.slice(at, m.index);
    at = open.lastIndex = close.lastIndex;
  }
  return out + html.slice(at);
}

/** One email, with its words in `text`. */
export async function readMail(source: Buffer | string): Promise<ParsedMail> {
  const mail = await simpleParser(source, options);
  if (!mail.text && typeof mail.html === "string" && mail.html.length > LONGEST) {
    const start = await simpleParser("Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n"
      + Buffer.from(withoutStyles(mail.html).slice(0, LONGEST - 1)).toString("base64").replace(/.{76}/g, "$&\r\n"), options);
    mail.text = start.text;
  }
  return mail;
}
