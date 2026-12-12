// Measures how quick the Mac interface is, in a headless Chrome, against a copy of KodeBots that is already
// running. It only looks: it opens chats, types into the message box without sending, and scrolls.
//
//   node scripts/speed-check.ts --url http://localhost:8790 --long "Talent Scout" --other "Chief of Staff"
//
// --long is a Bot with a long conversation, --other any second Bot. It refuses port 8787 (the copy you use every
// day) unless --live is given, because opening a chat marks it as read. Times are in milliseconds.
import path from "node:path";
import { chromium } from "playwright-core";

const arg = (name: string, fallback = "") => { const i = process.argv.indexOf("--" + name); return i > 0 ? process.argv[i + 1] ?? "" : fallback; };
const url = arg("url", "http://localhost:8790");
const long = arg("long"), other = arg("other");
if (!long || !other) { console.error('Say which chats to open: --long "<Bot with a long chat>" --other "<another Bot>"'); process.exit(2); }
if (new URL(url).port === "8787" && !process.argv.includes("--live")) { console.error("Port 8787 is the live copy. Add --live to measure it anyway (it marks the two chats as read)."); process.exit(2); }
process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(import.meta.dirname, "..", "data", "browsers");

// Runs in the page.
async function measure(names: { long: string; other: string }) {
  const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const sorted = (a: number[]) => [...a].sort((x, y) => x - y);
  const round = (n: number) => Math.round(n * 10) / 10;
  const stats = (a: number[]) => ({ median: round(sorted(a)[Math.floor(a.length / 2)]), slowest: round(Math.max(...a)) });
  const tasks: number[] = [];
  new PerformanceObserver((l) => l.getEntries().forEach((e) => tasks.push(Math.round(e.duration)))).observe({ entryTypes: ["longtask"] });
  const row = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("nav button")].find((b) => b.textContent!.includes(name));
  const titled = (name: string) => document.querySelector("main header .title")?.textContent?.trim() === name;
  const shown = (name: string) => titled(name) && !!document.querySelector(".transcript .column > :not(.first)");
  // From the click to the first frame that has the chat's messages on it.
  const open = async (name: string) => {
    const button = row(name);
    if (!button) throw new Error(`No Bot called "${name}" in the sidebar`);
    const t = performance.now();
    button.click();
    for (let i = 0; i < 600 && !shown(name); i++) await frame();
    await frame();
    return performance.now() - t;
  };
  const out: Record<string, unknown> = {};
  const openLong: number[] = [], openOther: number[] = [];
  await open(names.other); await wait(300);
  for (let i = 0; i < 7; i++) { openLong.push(await open(names.long)); await wait(250); openOther.push(await open(names.other)); await wait(250); }
  out.openLongChat = stats(openLong);
  out.openOtherChat = stats(openOther);
  await open(names.long); await wait(400);
  out.messagesOnScreen = document.querySelectorAll(".transcript .column > *").length;
  out.elements = document.querySelectorAll(".transcript *").length;
  // One key: from the keystroke to the next frame, and the part of it spent in the app's own code.
  const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  const keys: number[] = [], work: number[] = [];
  let text = "";
  for (let i = 0; i < 40; i++) {
    text += "what is new "[i % 12];
    await frame();
    const t = performance.now();
    set.call(box, text); box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
    work.push(performance.now() - t);
    await frame();
    keys.push(performance.now() - t);
  }
  set.call(box, ""); box.dispatchEvent(new Event("input", { bubbles: true }));
  out.keyToFrame = stats(keys);
  out.keyWork = stats(work);
  // Scrolling up through the long chat, 240 points a frame; earlier messages load on the way.
  const tr = document.querySelector<HTMLDivElement>(".transcript")!;
  tr.scrollTop = tr.scrollHeight; await frame(); await frame();
  const frames: number[] = [];
  let last = await frame();
  for (let i = 0; i < 240; i++) { tr.scrollTop -= 240; const now = await frame(); frames.push(now - last); last = now; }
  out.scrollFrame = { ...stats(frames), framesOver20: frames.filter((f) => f > 20).length, framesOver50: frames.filter((f) => f > 50).length, of: frames.length };
  await wait(500);
  out.messagesAfterScroll = document.querySelectorAll(".transcript .column > *").length;
  out.longTasks = { count: tasks.length, worst: tasks.length ? Math.max(...tasks) : 0 };
  return out;
}

const browser = await chromium.launch({ headless: true, channel: "chromium" });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  // Loading the app, three times; the first has nothing cached.
  const loads: { firstPaint: number; chatShown: number; script: string }[] = [];
  for (let i = 0; i < 3; i++) {
    const t = Date.now();
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForSelector(".transcript .column > :not(.first)");
    const chatShown = Date.now() - t;
    loads.push(await page.evaluate((chatShown) => ({
      firstPaint: Math.round(performance.getEntriesByType("paint")[0]?.startTime ?? 0), chatShown,
      script: performance.getEntriesByType("resource").filter((r) => r.name.endsWith(".js"))
        .map((r) => `${Math.round((r as PerformanceResourceTiming).decodedBodySize / 1024)} kB`).join(" + "),
    }), chatShown));
  }
  // --css "<rules>" adds styles for this run only, to try out a change before making it.
  if (arg("css")) await page.addStyleTag({ content: arg("css") });
  const result = await page.evaluate(measure, { long, other });
  console.log(JSON.stringify({ url, load: loads, ...result }, null, 2));
} finally { await browser.close(); }
