import { memo, useEffect, useState, type ReactNode } from "react";
import { Icon } from "./ui.tsx";

// Code in an answer: the language, a Copy button, and quiet colouring. The colouring is a small reader of our own
// that knows comments, strings, numbers and the common words of the languages Bots write most; a language it does not
// know is shown plain rather than coloured wrongly.
const C = "break case catch class const continue default do else enum export extends false finally for from function if implements import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield async await as";
const WORDS: Record<string, string> = {
  js: C, py: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield match case",
  sh: "if then else elif fi for while do done case esac function in return local export set unset echo cd exit source sudo",
  sql: "select from where and or not null insert into values update set delete create table drop alter add join left right inner outer full on group by order having limit offset as distinct union all case when then else end primary key references default index view with between like in is asc desc count sum avg min max",
  swift: "import let var func class struct enum protocol extension if else guard switch case default for while repeat return in is as nil true false self super init deinit throws throw try catch do async await actor static private public internal fileprivate some any where break continue weak mutating override",
  go: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false error string int bool",
  rust: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while Some None Ok Err",
  java: C + " public private protected final abstract boolean int long double float char byte short package throws synchronized struct unsigned signed sizeof include define namespace using template virtual override string bool auto fun val when object data companion",
  rb: "def end class module if elsif else unless while until do return yield self nil true false and or not begin rescue ensure require include attr_accessor puts",
  json: "true false null", yaml: "true false null yes no", css: "important media import supports keyframes from to",
};
const NAMES: Record<string, [string, string]> = {
  js: ["js", "JavaScript"], jsx: ["js", "JSX"], javascript: ["js", "JavaScript"], mjs: ["js", "JavaScript"], ts: ["js", "TypeScript"], tsx: ["js", "TSX"], typescript: ["js", "TypeScript"],
  py: ["py", "Python"], python: ["py", "Python"], sh: ["sh", "Shell"], bash: ["sh", "Shell"], zsh: ["sh", "Shell"], shell: ["sh", "Shell"], console: ["sh", "Shell"],
  sql: ["sql", "SQL"], swift: ["swift", "Swift"], go: ["go", "Go"], golang: ["go", "Go"], rust: ["rust", "Rust"], rs: ["rust", "Rust"], java: ["java", "Java"], kotlin: ["java", "Kotlin"], c: ["java", "C"], cpp: ["java", "C++"], "c++": ["java", "C++"], cs: ["java", "C#"], csharp: ["java", "C#"], php: ["js", "PHP"], dart: ["java", "Dart"],
  ruby: ["rb", "Ruby"], rb: ["rb", "Ruby"], json: ["json", "JSON"], jsonc: ["json", "JSON"], yaml: ["yaml", "YAML"], yml: ["yaml", "YAML"], toml: ["yaml", "TOML"], css: ["css", "CSS"], scss: ["css", "SCSS"],
  html: ["", "HTML"], xml: ["", "XML"], diff: ["diff", "Diff"], md: ["", "Markdown"], markdown: ["", "Markdown"], text: ["", "Text"], txt: ["", "Text"], plaintext: ["", "Text"], csv: ["", "CSV"],
};
const STRING = `"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'`;
const COMMENT: Record<string, string> = { py: "#[^\\n]*", sh: "(?<![\\w$])#[^\\n]*", rb: "#[^\\n]*", yaml: "(?<!\\S)#[^\\n]*", sql: "--[^\\n]*|/\\*[^]*?(?:\\*/|$)", css: "/\\*[^]*?(?:\\*/|$)", json: "(?!)" };
const readers = new Map<string, { re: RegExp; words: Set<string> }>();
function readerFor(kind: string) {
  let r = readers.get(kind);
  if (!r) {
    const long = kind === "py" ? `"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|` : kind === "js" || kind === "go" ? "`(?:\\\\.|[^`\\\\])*(?:`|$)|" : "";
    r = {
      re: new RegExp(`(${COMMENT[kind] ?? "//[^\\n]*|/\\*[^]*?(?:\\*/|$)"})|(${long}${STRING})|((?<![\\w.])(?:0x[\\da-f]+|\\d[\\d_]*(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b)|([A-Za-z_][\\w]*)`, "gi"),
      words: new Set(WORDS[kind].split(" ")),
    };
    readers.set(kind, r);
  }
  return r;
}
export function coloured(text: string, kind: string): ReactNode {
  if (kind === "diff") return text.split("\n").map((l, i) => <span key={i} className={/^\+(?!\+\+)/.test(l) ? "c-add" : /^-(?!--)/.test(l) ? "c-del" : /^@@/.test(l) ? "c-note" : undefined}>{l}{"\n"}</span>);
  if (!WORDS[kind] || text.length > 40_000) return text;
  const { re, words } = readerFor(kind), out: ReactNode[] = [];
  let at = 0;
  const add = (cls: string, from: number, s: string) => { if (from > at) out.push(text.slice(at, from)); out.push(<span key={from} className={cls}>{s}</span>); at = from + s.length; };
  for (const m of text.matchAll(re)) {
    const s = m[0], i = m.index!;
    if (!s) continue;
    if (m[1]) add("c-note", i, s);
    else if (m[2]) add((kind === "json" || kind === "yaml") && /^\s*:/.test(text.slice(i + s.length, i + s.length + 4)) ? "c-name" : "c-text", i, s);
    else if (m[3]) add("c-num", i, s);
    else if (words.has(kind === "sql" ? s.toLowerCase() : s)) add("c-word", i, s);
    else if (kind === "yaml" ? /^[ \t-]*$/.test(text.slice(text.lastIndexOf("\n", i) + 1, i)) && text[i + s.length] === ":" : text[i + s.length] === "(") add("c-name", i, s);
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

export const CodeBlock = memo(function CodeBlock({ text, lang }: { text: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const [kind, name] = NAMES[lang.toLowerCase()] ?? ["", lang];
  const body = text.replace(/\n$/, "");
  const copy = () => { void navigator.clipboard.writeText(body).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }); };
  return (
    <div className="codeblock" dir="ltr">
      <div className="code-head"><span>{name || "Code"}</span><button type="button" onClick={copy} aria-label="Copy this code"><Icon name={copied ? "check" : "copy"} size={13} />{copied ? "Copied" : "Copy"}</button></div>
      <pre dir="ltr" tabIndex={0}><code>{coloured(body, kind)}</code></pre>
    </div>
  );
});

type Katex = { renderToString: (tex: string, o: object) => string };
let katex: Katex | null = null, coming: Promise<void> | null = null;
export const MathText = memo(function MathText({ code }: { code: string }) {
  const [, ready] = useState(!!katex);
  useEffect(() => {
    if (katex) return;
    let live = true;
    coming ??= import("katex").then((m) => { katex = (m.default ?? m) as unknown as Katex; });
    coming.then(() => { if (live) ready(true); }, () => { coming = null; });
    return () => { live = false; };
  }, []);
  const wide = code[1] === "D", tex = code.slice(2);
  let html = "";
  // `trust` stays off, so a formula cannot hold a link or load anything.
  if (katex) try { html = katex.renderToString(tex, { output: "mathml", displayMode: wide, throwOnError: true, trust: false, maxExpand: 200 }); } catch { /* not a formula after all: shown as it was written */ }
  if (!html) return <code>{tex}</code>;
  return <span className={"math" + (wide ? " wide" : "")} dir="ltr" dangerouslySetInnerHTML={{ __html: html }} />;
});
