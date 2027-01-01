import { z } from "zod";
import type { Locator, Page, Response } from "playwright-core";
import { hasRule } from "./db.ts";
import {
  arrived, canShow, capture, fillLogin, findRef, isCrash, isSecretField, keepInTab, pageFor, pageShot, plainError, resolvePublic, robotCheck, screenshot,
  scrollPage, settled, showForCheck, snapshot, takeDialogs, takePopup, working, type Check,
} from "./browser.ts";
import { rememberPage } from "./seen.ts";
import { forModel } from "./pictures.ts";
import { loginsFor, rememberTransient, saveLogin, scrubSecrets, siteOf } from "./vault.ts";
import { DENIED, EXPIRED, tool, type Ctx, type Tool } from "./tool-types.ts";

// The browser is network access: a Bot could carry workspace data out in an address or a form.
// So it is off per Bot by default, and every website is approved by exact hostname, separately for
// reading it ("site-read") and for clicking or typing on it ("site-act", which includes reading).

function requireOn(ctx: Ctx) {
  if (!ctx.bot.browser) throw new Error("The browser is turned off for this Bot. The user can turn it on under Details.");
}

// "example.com" and "www.example.com" are one website to everybody, and nearly every site sends a visitor
// from one to the other. An answer for either holds for both, so one link does not ask twice.
const twins = (host: string) => (host.startsWith("www.") ? [host, host.slice(4)] : [host, `www.${host}`]);

async function allowSite(ctx: Ctx, host: string, level: "read" | "act", detail: string): Promise<void> {
  // Saved "always allow" answers were given for the user's own requests. Work started by another Bot's
  // message does not get them: otherwise a Bot with no browser could borrow one that is signed in somewhere.
  const saved = (lvl: string, h: string) => ctx.origin !== "bot" && hasRule(ctx.bot.id, `site-${lvl}`, h);
  const has = (lvl: string) => twins(host).some((h) => ctx.grants.has(`${lvl}:${h}`) || saved(lvl, h));
  if (has("act") || (level === "read" && has("read"))) return;
  const decision = await ctx.approve({
    title: level === "read" ? `read ${host} in the browser` : `click and type on ${host}`,
    summary: detail,
    rule: { kind: `site-${level}`, pattern: host },
  });
  if (decision === "deny") throw new Error(DENIED);
  if (decision === "expired") throw new Error(EXPIRED);
  // "Allow once" for reading lasts for this run. For clicking and typing it covers this one action only:
  // on a signed-in site the next click could be Send or Buy, and the user should see that card too.
  if (level === "read") ctx.grants.add(`read:${host}`);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Failures that are often gone a moment later: a dropped connection, a site that hung up once.
const PASSING = /net::ERR_(CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_TIMED_OUT|TUNNEL_CONNECTION_FAILED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR|TIMED_OUT|NETWORK_CHANGED|SOCKET_NOT_CONNECTED)/;

/**
 * AliExpress sends a browser that has been there before from a shared link to "/item/123.html&channel=x?y=z", an
 * address it then says does not exist: its "&channel" is in the wrong place. When a redirect went through such an
 * address and ended at an error page, this is the address it meant. Otherwise null.
 */
function meantAddress(answer: Response | null): string | null {
  if (!answer) return null;
  const end = new URL(answer.url());
  if (answer.status() < 400 && !/(^|[/_-])(error|404)([/._-]|$)/i.test(end.pathname)) return null;
  for (let r = answer.request().redirectedFrom(); r; r = r.redirectedFrom()) {
    const hop = new URL(r.url()), page = /^(\/.*\.html?)&[^/]*$/i.exec(hop.pathname);
    if (page) return hop.origin + page[1];
  }
  return null;
}

/** Takes the Bot's tab to an address. The site was approved for reading by the caller, before any request is made. */
async function go(ctx: Ctx, address: string): Promise<{ page: Page; status: number | null; note: string; slow?: boolean }> {
  for (let attempt = 0; ; attempt++) {
    const page = await pageFor(ctx.bot.id);
    const before = page.url();
    try {
      let answer = await page.goto(address, { waitUntil: "domcontentloaded" });
      // No new question is asked for it: the site's own redirect has just been to this very host.
      const meant = meantAddress(answer);
      if (meant) answer = await page.goto(meant, { waitUntil: "domcontentloaded" });
      // The app's own proxy refused it: the address, or one it led on to, is on this Mac or the local network.
      if (answer?.status() === 403 && (await answer.headerValue("x-kodebots").catch(() => null)) === "blocked") {
        await page.goto("about:blank").catch(() => {});
        throw new Error("That address leads to one on this Mac or the local network. It is blocked.");
      }
      return { page, status: answer?.status() ?? null, note: "" };
    } catch (e) {
      const said = String((e as Error)?.message ?? e);
      if (ctx.signal.aborted) throw e;
      // A page that is slow to finish has usually shown most of itself by then. What arrived is worth more than a failure.
      if (/Timeout \d+ms exceeded/.test(said) && /^https?:/.test(page.url()) && page.url() !== before) {
        const words = await Promise.race([page.evaluate(() => document.body?.innerText.trim().length ?? 0).catch(() => 0), pause(3000).then(() => 0)]);
        if (words > 0) return { page, status: null, slow: true, note: "\n[The page was still loading after 30 seconds. This is what had arrived by then; browser_read shows it again later.]" };
      }
      // The tab died while loading, or the connection dropped: once more (in a new tab, if it died) before reporting a failure.
      if (attempt === 0 && isCrash(e)) continue;
      if (attempt === 0 && PASSING.test(said)) { await pause(1500); continue; }
      throw e;
    }
  }
}

const TAKE_CONTROL = "The person can pass it once themselves with “Take control” in the Computer panel, and the browser remembers it afterwards: tell them that, and what you were trying to open.";
/** What to say above a page that is not what was asked for: a robot check, a refusal, an error of the site's. */
function warning(check: Check | null, status: number | null): string {
  if (check?.kind === "check" && check.over) {
    return `[A robot check has come up over this page (${check.what}). What follows is the page itself, which had arrived by then: use it, but some of it may be missing. ` +
      `Do not click or type on this page, do not try to pass the check, and do not reload it or open more of this site now. If what you need is not below: ${TAKE_CONTROL}]\n\n`;
  }
  if (check?.kind === "check") {
    return `[This is not the page itself: the site is showing a robot check (${check.what}). Do not try to pass it, and do not reload it or try other addresses on this site, ` +
      `which makes a site stricter. ${TAKE_CONTROL} Meanwhile, see whether web_search or another site has what is needed.]\n\n`;
  }
  if (check?.kind === "refused" || status === 403) {
    return `[The site refused this visit${status ? ` (it answered ${status})` : ""}: what follows is its refusal, not the page. Do not keep retrying. Opening the site once with “Take control” ` +
      `in the Computer panel sometimes clears this: tell the person, or get the information another way (web_search, another site).]\n\n`;
  }
  if (status === 429) return "[The site says this browser has visited too often (it answered 429). Leave it for some minutes; do not retry now.]\n\n";
  if (status === 404 || status === 410) return `[The site says there is no page at this address (it answered ${status}).]\n\n`;
  if (status && status >= 500) return `[The site answered with an error of its own (${status}), so what follows may be only its error message. It may work later.]\n\n`;
  return "";
}

/**
 * A robot check only a person can pass: asks them, and if they agree shows the page in a window on the Mac until they
 * have. Null when that is not possible now (nobody is there to ask, or another Bot is using the browser).
 * Asked once per site and run, so a site that keeps asking does not keep asking the person.
 */
async function askPerson(ctx: Ctx, host: string, url: string): Promise<{ note: string; text?: string } | null> {
  const id = ctx.bot.id, once = `check:${siteOf(host)}`;
  if (ctx.origin !== "chat" || ctx.inGroup || ctx.grants.has(once) || !canShow(id)) return null;
  ctx.grants.add(once);
  const decision = await ctx.approve({
    title: `show you the robot check on ${host}`,
    summary: `${host} wants to see that a person is there before it shows ${url.length > 120 ? url.slice(0, 119) + "…" : url}\nAllow this and a browser window opens on this Mac. Pass the check in it: the window closes by itself, and the work goes on.`,
    review: false, macOnly: true,
  });
  if (decision !== "once" && decision !== "always") return { note: "\n[The person was asked to pass the check in a window and chose not to. Go on without this page.]" };
  if (!canShow(id)) return { note: "\n[The window could not be opened: the browser is in use by another Bot, or is open already.]" };
  const { end, text, url: at } = await showForCheck(id, ctx.signal);
  if (end === "late") return { note: "\n[The window was open for the person for some minutes, but the check was not passed.]" };
  // What was read in the window counts only if it was still this site: the person may have gone elsewhere in it.
  const same = !!at && new URL(at).hostname === host;
  return { note: "\n[The person opened the window for the check on this site.]", text: end === "passed" && same ? text : undefined };
}

// After anything that can change the page: make sure the Bot is still somewhere it may read, and only
// then return what is on it. A click or redirect that lands on an unapproved site asks first.
// `status` is what the site answered when an address was opened; `slow` says the page is known not to finish loading.
async function settle(ctx: Ctx, page: Page, note = "", from: { status?: number | null; slow?: boolean; depth?: number } = {}): Promise<string> {
  const id = ctx.bot.id, depth = from.depth ?? 0, status = from.status ?? null;
  if (!from.slow) await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
  await settled(page, from.slow ? 2000 : undefined);
  const began = Date.now(), whole = from.slow || await arrived(page);
  if (whole && Date.now() - began > 400) await settled(page, 3000); // it had to be waited for, so it has only just come
  // The step opened a new tab, which was closed (browser.ts). The Bot's own tab goes to its address instead,
  // after the same question browser_open asks, and before any request is made from this tab.
  const popup = await takePopup(id);
  if (popup !== undefined && depth < 2) {
    if (!popup) note += "\n[That tried to open a new tab with no web address in it; it was closed.]";
    else {
      const to = new URL(popup);
      await resolvePublic(to.hostname).catch(() => { throw new Error(`That opened a new tab at ${to.origin}, which is on this Mac or the local network, or does not exist. It is blocked; your tab stayed where it was.`); });
      await allowSite(ctx, to.hostname, "read", popup);
      const went = await go(ctx, popup);
      return settle(ctx, went.page, `${note}${went.note}\n[That opened a new tab. You have one tab, so it went to the new tab's address instead; browser_back returns to the page you were on.]`, { ...went, depth: depth + 1 });
    }
  }
  for (const line of takeDialogs(id)) note += `\n[${line}]`;
  const url = page.url();
  if (url === "about:blank") return "The browser is on a blank page." + note;
  if (url.startsWith("chrome-error:")) {
    await capture(id);
    throw new Error("The page could not be loaded: the site did not answer, or its address is blocked. Use browser_back to return to the page you were on.");
  }
  let parsed: URL;
  try { parsed = new URL(url); } catch { parsed = new URL("about:invalid"); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    await page.goto("about:blank").catch(() => {});
    await capture(id);
    throw new Error("The browser ended up at an address that is not a web page. It was closed; nothing was read.");
  }
  try {
    await allowSite(ctx, parsed.hostname, "read", url);
  } catch (e) {
    await page.goto("about:blank").catch(() => {});
    await capture(id);
    throw e;
  }
  // A check that passes by itself (the "Just a moment" kind) is given a few seconds to do so. The page that
  // follows may be on another site, so it is settled from the start.
  let check = await robotCheck(page);
  if (check?.passes && depth < 2) {
    for (let i = 0; i < 8 && check?.passes; i++) { await pause(1000); check = await robotCheck(page); }
    if (!check) return settle(ctx, page, note, { depth: depth + 1 });
  }
  await capture(id);
  if (check?.kind === "check" && !check.over) {
    const asked = await askPerson(ctx, parsed.hostname, url);
    if (asked) {
      // The window had its own tab, and the person may have closed it: back to the page, hidden again.
      let now = await pageFor(id);
      if (!/^https?:/.test(now.url())) now = (await go(ctx, url)).page;
      await settled(now);
      await arrived(now);
      const again = await robotCheck(now);
      if (asked.text && again?.kind === "check" && !again.over) {
        return asked.text + asked.note + "\n[The page above was read in that window. The site has put its check up again since, so nothing on it can be clicked now.]";
      }
      return settle(ctx, now, note + asked.note, { depth });
    }
  }
  if (!whole && !check) note += "\n[Only the outline of this page arrived, without a title or its content. The site may be keeping the page back from this browser: do not take it for an empty page or a product that is gone. Try browser_read once in a moment; if nothing more has come, say so or use another source.]";
  const blocked = check?.kind === "check" || check?.kind === "refused";
  if (!blocked) await notePage(id, page).catch(() => {});
  return warning(check, status) + (await snapshot(page)) + note
    + (check?.kind === "box" ? "\n[This page has a CAPTCHA box on it. Only the person can do it, with “Take control” in the Computer panel; do not try.]" : "");
}

/** Keeps what a link to this page would be shown with: its title, its own line about itself, and the picture just taken. */
async function notePage(botId: string, page: Page) {
  const info = await page.evaluate(() => {
    const meta = (n: string) => document.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.getAttribute("content") ?? "";
    return { title: meta("og:title") || document.title, about: meta("og:description") || meta("description"), site: meta("og:site_name") };
  });
  rememberPage(botId, { url: page.url(), title: String(info.title ?? ""), about: String(info.about ?? ""), site: String(info.site ?? "") }, screenshot(botId));
}

async function current(ctx: Ctx): Promise<{ page: Page; host: string }> {
  requireOn(ctx);
  const page = await pageFor(ctx.bot.id);
  const url = page.url();
  if (!/^https?:/.test(url)) throw new Error("No page is open. Use browser_open first.");
  return { page, host: new URL(url).hostname };
}

// Finds the element for a ref from the last page summary. A ref goes stale when the page changes.
// `host` is where a click or a typed word would land: the page's own site, or, for something inside an
// embedded frame, the site that frame comes from. That is the site the person is asked about.
async function target(ctx: Ctx, page: Page, ref: number) {
  const found = await findRef(page, ref);
  if (!found) throw new Error(`Ref ${ref} is not on the page any more. Here is the page as it is now:\n\n${await settle(ctx, page)}`);
  const { loc, frame } = found;
  const quick = { timeout: 2000 };
  const label = ((await loc.innerText(quick).catch(() => "")) || (await loc.getAttribute("aria-label", quick).catch(() => "")) || (await loc.getAttribute("placeholder", quick).catch(() => ""))
    || (await loc.getAttribute("name", quick).catch(() => "")) || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const pageHost = new URL(page.url()).hostname;
  let host = pageHost;
  try { const u = new URL(frame.url()); if (u.protocol === "http:" || u.protocol === "https:") host = u.hostname; } catch {}
  return { loc, label, host, where: host === pageHost ? page.url() : `${page.url()}, in a part of the page that comes from ${host}` };
}

/** Clicks the way a person would. When something lies over the element, or it will not hold still, the element itself is clicked. */
async function press(loc: Locator): Promise<string> {
  await keepInTab(loc);
  await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  try {
    await loc.click({ timeout: 4000 });
    return "";
  } catch (e) {
    if (isCrash(e) || !/Timeout \d+ms exceeded|intercepts pointer events|not visible|outside of the viewport|not stable/i.test(String((e as Error)?.message ?? e))) throw e;
    // What lies over it may be a robot check, and that is not to be reached around.
    if ((await robotCheck(loc.page()))?.kind === "check") throw new Error(`A robot check is over this page, so nothing on it can be clicked. ${TAKE_CONTROL}`);
    await loc.evaluate((el: HTMLElement) => el.click(), undefined, { timeout: 3000 });
    return "\n[Something was covering that element (a banner or a pop-up, perhaps), so it was clicked directly. If the page did not change, close what is in the way first.]";
  }
}

/** True when the page shows, in plain sight, a password the vault holds. A step's text has such words taken out
 *  before a model sees it; a picture cannot be cleaned that way, so such a page is not shown as one. */
async function showsSecret(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    const words = await frame.evaluate(() => (document.body?.innerText ?? "") + "\n" +
      [...document.querySelectorAll("input, textarea")].map((el) => ((el as HTMLInputElement).type === "password" ? "" : (el as HTMLInputElement).value)).join("\n")).catch(() => "");
    if (words && scrubSecrets(words) !== words) return true;
  }
  return false;
}

const ref = z.number().int().min(1).describe("The number of the element in the last page summary");
const PAGE_RESULT = "Returns the page as text: its visible text, a numbered list of things you can click or type into, and the pictures on it with their addresses.";

/** A browser tool. While it runs, a new tab or a message box that appears is its doing (browser.ts); a failure comes back in plain words. */
const browserTool = <S extends z.ZodType>(t: Tool<S>) => tool<S>({
  ...t,
  run: async (input, ctx) => {
    const over = working(ctx.bot.id);
    try {
      return await t.run(input, ctx);
    } catch (e) {
      const plain = plainError(e);
      if (plain !== e) await capture(ctx.bot.id);
      throw plain;
    } finally { over(); }
  },
});

export const BROWSER_TOOLS = [
  browserTool({
    name: "browser_open",
    description:
      "Open a web address in your browser. " + PAGE_RESULT + " The user approves each website the first time. " +
      "Only public http and https addresses work; addresses on this Mac or the local network are blocked. " +
      "If the result begins by saying the site shows a robot check or refused the visit, do what it says there: do not retry.",
    input: z.object({ url: z.string().min(1).max(2000) }),
    summarize: (i) => i.url,
    run: async (i, ctx) => {
      requireOn(ctx);
      let url: URL;
      try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(i.url) ? i.url : `https://${i.url}`); } catch { throw new Error("That is not a valid web address."); }
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https addresses can be opened.");
      await resolvePublic(url.hostname).catch(() => { throw new Error("That address is on this Mac or the local network, or does not exist. It is blocked."); });
      // Ask before the request is made: the address itself can carry data out.
      await allowSite(ctx, url.hostname, "read", url.href);
      const went = await go(ctx, url.href);
      return settle(ctx, went.page, went.note, went);
    },
  }),
  browserTool({
    name: "browser_read",
    description: "Read the page your browser is on now, for example after the user signed in or the page changed. " + PAGE_RESULT,
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => settle(ctx, (await current(ctx)).page),
  }),
  browserTool({
    name: "browser_look",
    description: "Look at the page your browser is on as a picture: the part in view now, as the person would see it. Use it when the text is not enough: " +
      "product photos, a chart or a map, how a page is laid out, words that are inside a picture, or to see why a step did not do what you expected. " +
      "It shows one window's worth; use browser_scroll first to look at another part. The person does not see this picture, and the refs are those of the last page summary.",
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => {
      const { page, host } = await current(ctx);
      await allowSite(ctx, host, "read", page.url());
      if (await showsSecret(page)) throw new Error("This page shows one of the person's saved passwords in plain sight, so it is not shown to you as a picture. Use browser_read for its text.");
      const shot = await pageShot(ctx.bot.id);
      if (!shot) throw new Error("The page could not be shown as a picture just now. Use browser_read for its text, or try once more.");
      const made = await forModel(shot, "The picture of the page");
      if ("skipped" in made) throw new Error(made.skipped);
      return { text: `This is what is in view now at ${page.url()}.`, images: [made] };
    },
  }),
  browserTool({
    name: "browser_click",
    description: "Click an element on the current page by its ref number. The user approves clicking and typing once per website. " +
      "A link that would open a new tab opens in your one tab instead. " + PAGE_RESULT,
    input: z.object({ ref }),
    summarize: (i) => `[${i.ref}]`,
    run: async (i, ctx) => {
      const { page } = await current(ctx);
      const { loc, label, host, where } = await target(ctx, page, i.ref);
      await allowSite(ctx, host, "act", `Click “${label || "element " + i.ref}” on ${where}`);
      return settle(ctx, page, await press(loc));
    },
  }),
  browserTool({
    name: "browser_type",
    description:
      "Type text into a field on the current page by its ref number, replacing what is there. Set submit to press Enter after. " +
      "Password, one-time-code and payment fields are refused: ask the user to fill those themselves. For a dropdown use browser_select. " + PAGE_RESULT,
    input: z.object({ ref, text: z.string().max(5000), submit: z.boolean().default(false) }),
    summarize: (i) => `[${i.ref}] ${i.text.slice(0, 80)}`,
    run: async (i, ctx) => {
      const { page } = await current(ctx);
      const { loc, label, host, where } = await target(ctx, page, i.ref);
      if (await isSecretField(loc)) {
        throw new Error("That is a sign-in or payment field. Only the user can fill it: ask them to use “Take control” in the Computer panel, then continue when they say so.");
      }
      const kind = await loc.evaluate((el: HTMLElement) => el.tagName === "SELECT" ? "select"
        : el.isContentEditable || el.tagName === "TEXTAREA" || /^(textbox|searchbox|combobox)$/.test(el.getAttribute("role") ?? "") ? "text"
        : el.tagName === "INPUT" && !/^(checkbox|radio|submit|button|reset|file|image|range|color|hidden)$/.test((el as HTMLInputElement).type) ? "text" : "other");
      if (kind === "select") throw new Error("That is a dropdown list. Choose from it with browser_select.");
      if (kind === "other") throw new Error("That is not a field that takes text. Pick the field itself from the list (a “field” or “text area”), or click this element with browser_click.");
      await allowSite(ctx, host, "act", `Type “${i.text.slice(0, 200)}” into “${label || "field " + i.ref}”${i.submit ? " and press Enter" : ""} on ${where}`);
      let direct = true;
      try {
        await loc.fill(i.text, { timeout: 6000 });
      } catch (e) {
        if (isCrash(e)) throw e;
        // An editor a script draws, or a box that only takes keys: click into it and type as a person would.
        direct = false;
        await press(loc);
        await page.keyboard.press("ControlOrMeta+A");
        await page.keyboard.insertText(i.text);
      }
      if (i.submit) await (direct ? loc.press("Enter", { timeout: 6000 }) : page.keyboard.press("Enter"));
      return settle(ctx, page);
    },
  }),
  browserTool({
    name: "browser_select",
    description: "Choose an option in a dropdown on the current page: the dropdown's ref number and the option's text as the page summary lists it. " +
      "It is approved like clicking and typing. For menus that are not a dropdown (they open when clicked), use browser_click. " + PAGE_RESULT,
    input: z.object({ ref, option: z.string().trim().min(1).max(200).describe("The text of the option to choose") }),
    summarize: (i) => `[${i.ref}] ${i.option.slice(0, 80)}`,
    run: async (i, ctx) => {
      const { page } = await current(ctx);
      const { loc, label, host, where } = await target(ctx, page, i.ref);
      const options = await loc.evaluate((el: HTMLElement) => el instanceof HTMLSelectElement
        ? [...el.options].map((o) => ({ text: o.text.replace(/\s+/g, " ").trim(), value: o.value, off: o.disabled })) : null);
      if (!options) throw new Error("That is not a dropdown list. Click it with browser_click, then click the choice that appears.");
      const want = i.option.replace(/\s+/g, " ").toLowerCase(), open = options.filter((o) => !o.off);
      const holding = open.filter((o) => o.text.toLowerCase().includes(want));
      const pick = open.find((o) => o.text.toLowerCase() === want) ?? open.find((o) => o.value.toLowerCase() === want) ?? (holding.length === 1 ? holding[0] : undefined);
      if (!pick) throw new Error(`That dropdown has no choice “${i.option}”${holding.length > 1 ? " that is the only one of its kind" : ""}. Its choices: ${open.slice(0, 60).map((o) => o.text).join(" | ") || "(none)"}`);
      await allowSite(ctx, host, "act", `Choose “${pick.text}” in “${label || "dropdown " + i.ref}” on ${where}`);
      await loc.selectOption({ index: options.indexOf(pick) }, { timeout: 6000 });
      return settle(ctx, page);
    },
  }),
  browserTool({
    name: "browser_sign_in",
    description:
      "Sign in on the page your browser is on. The app fills the user's saved login for this exact site, or asks " +
      "the user for it in a Secure Form, and submits it. You are never shown the username's password, and you do " +
      "not choose which login is used: the app picks it from the page's real address. The user approves each use. " +
      "Use this instead of typing credentials. It cannot do single sign-on, passkeys, CAPTCHAs or texted codes: " +
      "for those ask the user to use Take control. " + PAGE_RESULT,
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => {
      if (ctx.origin === "bot") throw new Error("Signing in is not available to work started by another Bot's message. Tell that Bot the user must ask you directly.");
      const { page, host } = await current(ctx);
      if (new URL(page.url()).protocol !== "https:") throw new Error("This page is not encrypted (http), so a login will not be typed into it.");
      const site = siteOf(host);
      const saved = loginsFor(page.url());
      let username: string, password: string;
      if (saved.length) {
        // Every use of a saved login shows a card with the site and the account. No "always allow", no Auto Review.
        const decision = await ctx.approve({ title: `sign in to ${site} as ${saved[0].username}`, summary: `Fill the saved login into ${page.url()}`, review: false });
        if (decision === "deny") throw new Error(DENIED);
        if (decision === "expired") throw new Error(EXPIRED);
        ({ username, password } = saved[0]);
      } else {
        const answer = await ctx.secureForm({ site, fields: ["username", "password"] });
        if (!answer?.username || !answer.password) throw new Error("The user did not provide a login for this site. Ask them how they want to proceed.");
        ({ username, password } = answer as { username: string; password: string });
        rememberTransient(password);
        if (answer.save) saveLogin({ site, username, password });
      }
      // The user may have answered minutes later: make sure the browser is still on the site they approved.
      if (siteOf(new URL(page.url()).hostname) !== site) throw new Error("The page moved to a different site while waiting. Nothing was filled.");
      const result = await fillLogin(page, username, password);
      return settle(ctx, page, result === "submitted"
        ? "\n\n[The app filled and submitted the login. You were not shown the values.]"
        : "\n\n[The app filled the username, but no password field appeared. The site may use another sign-in method.]");
    },
  }),
  browserTool({
    name: "browser_scroll",
    description: "Scroll the current page: down or up by about one window, or to its bottom or top. Many pages load more as they are scrolled " +
      "(further results, reviews, pictures), and a long page's text is shown a part at a time, around what is in view. " + PAGE_RESULT,
    input: z.object({
      to: z.enum(["down", "up", "bottom", "top"]).default("down"),
      screens: z.number().int().min(1).max(5).default(1).describe("How many windows to move, for down and up"),
    }),
    summarize: (i) => (i.screens > 1 && (i.to === "down" || i.to === "up") ? `${i.to} × ${i.screens}` : i.to),
    run: async (i, ctx) => {
      const { page } = await current(ctx);
      const moved = await scrollPage(page, i.to, i.screens);
      return settle(ctx, page, moved ? "" : `\n[The page did not move: it is at its ${i.to === "up" || i.to === "top" ? "top" : "end"} already, or it does not scroll.]`);
    },
  }),
  browserTool({
    name: "browser_key",
    description: "Press a key on the current page: Enter, Escape or Tab, the arrow keys to move through a list of suggestions, or PageDown and PageUp to scroll. " + PAGE_RESULT,
    input: z.object({ key: z.enum(["PageDown", "PageUp", "Enter", "Escape", "Tab", "ArrowDown", "ArrowUp"]) }),
    summarize: (i) => i.key,
    run: async (i, ctx) => {
      const { page, host } = await current(ctx);
      // Scrolling is reading. The key itself would do nothing while a field has the focus, so the page is scrolled instead.
      if (i.key === "PageDown" || i.key === "PageUp") {
        await scrollPage(page, i.key === "PageDown" ? "down" : "up");
        return settle(ctx, page);
      }
      await allowSite(ctx, host, "act", `Press ${i.key} on ${page.url()}`);
      await page.keyboard.press(i.key);
      return settle(ctx, page);
    },
  }),
  browserTool({
    name: "browser_back",
    description: "Go back one page in your browser's history. " + PAGE_RESULT,
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => {
      requireOn(ctx);
      // Also from a page that failed to load, which is not a web page and has nothing to read.
      const page = await pageFor(ctx.bot.id);
      const before = page.url();
      const answer = await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => null);
      return settle(ctx, page, !answer && page.url() === before ? "\n[There is no earlier page to go back to.]" : "");
    },
  }),
];
