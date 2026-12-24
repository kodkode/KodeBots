// Formulas. A model writes them as \( … \), \[ … \], $$ … $$ or $ … $. They are turned into marked pieces of code
// before the Markdown is read, so nothing inside them is taken for Markdown, and drawn as MathML, which the browser
// sets by itself: no fonts and nothing from the internet. The part that reads them is loaded the first time one is seen.
const MARK = "\uE000";
const piece = (tex: string, wide: boolean) => {
  const t = tex.trim().replace(/\s*\n\s*/g, " ");
  if (!t || t.includes("`")) return null;
  // A bar would end a table's cell.
  return "`" + MARK + (wide ? "D" : "I") + (/\\begin\{array\}/.test(t) ? t : t.replace(/\\\|/g, "\\Vert ").replace(/\|/g, "\\vert ")) + "`";
};
export function markMath(text: string): string {
  if (!/\$|\\[([]/.test(text)) return text;
  return text.split(/(```[^]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => i % 2 ? part : part
    .replace(/\$\$([^]+?)\$\$/g, (all, t) => piece(t, true) ?? all)
    .replace(/\\\[([^]+?)\\\]/g, (all, t) => piece(t, true) ?? all)
    .replace(/\\\(([^]+?)\\\)/g, (all, t) => piece(t, false) ?? all)
    // A single dollar is money far more often than a formula: it counts only around something that reads like one.
    .replace(/(?<![\\$\w`])\$(?=\S)([^$\n`]*?\S)\$(?![\w$])/g, (all, t: string) => (/[\\^_{}=]|^[A-Za-z]'?$/.test(t) ? piece(t, false) ?? all : all))).join("");
}
export const isMath = (code: string) => code.startsWith(MARK);
