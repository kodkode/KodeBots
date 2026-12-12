import { z } from "zod";
import type { Page } from "playwright-core";
import { hasRule } from "./db.ts";
import { capture, fillLogin, isCrash, isSecretField, pageFor, resolvePublic, screenshot, snapshot, takePopup } from "./browser.ts";
import { rememberPage } from "./seen.ts";
import { loginsFor, rememberTransient, saveLogin, siteOf } from "./vault.ts";
import { DENIED, EXPIRED, tool, type Ctx } from "./tool-types.ts";

// The browser is network access: a Bot could carry workspace data out in an address or a form.
// So it is off per Bot by default, and every website is approved by exact hostname, separately for
// reading it ("site-read") and for clicking or typing on it ("site-act", which includes reading).

function requireOn(ctx: Ctx) {
  if (!ctx.bot.browser) throw new Error("The browser is turned off for this Bot. The user can turn it on under Details.");
}

async function allowSite(ctx: Ctx, host: string, level: "read" | "act", detail: string): Promise<void> {
  // Saved "always allow" answers were given for the user's own requests. Work started by another Bot's
  // message does not get them: otherwise a Bot with no browser could borrow one that is signed in somewhere.
  const saved = (lvl: string) => ctx.origin !== "bot" && hasRule(ctx.bot.id, `site-${lvl}`, host);
  const has = (lvl: string) => ctx.grants.has(`${lvl}:${host}`) || saved(lvl);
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

// After anything that can change the page: make sure the Bot is still somewhere it may read, and only
// then return what is on it. A click or redirect that lands on an unapproved site asks first.
async function settle(ctx: Ctx, page: Page, note = ""): Promise<string> {
  await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(400);
  const url = page.url();
  const popup = takePopup(ctx.bot.id);
  if (popup) note += `\nThat opened a new tab at ${popup}, which was closed. Use browser_open to go there if needed.`;
  if (url === "about:blank") return "The browser is on a blank page." + note;
  let parsed: URL;
  try { parsed = new URL(url); } catch { parsed = new URL("about:invalid"); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    await page.goto("about:blank").catch(() => {});
    await capture(ctx.bot.id);
    throw new Error("The browser ended up at an address that is not a web page. It was closed; nothing was read.");
  }
  try {
    await allowSite(ctx, parsed.hostname, "read", url);
  } catch (e) {
    await page.goto("about:blank").catch(() => {});
    await capture(ctx.bot.id);
    throw e;
  }
  await capture(ctx.bot.id);
  await notePage(ctx.bot.id, page).catch(() => {});
  return (await snapshot(page)) + note;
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
async function target(ctx: Ctx, page: Page, ref: number) {
  const loc = page.locator(`[data-bc="${ref}"]`).first();
  if (await loc.count() === 0) {
    throw new Error(`Ref ${ref} is not on the page any more. Here is the page as it is now:\n\n${await settle(ctx, page)}`);
  }
  const label = ((await loc.innerText().catch(() => "")) || (await loc.getAttribute("aria-label")) || (await loc.getAttribute("placeholder")) || (await loc.getAttribute("name")) || "").replace(/\s+/g, " ").trim().slice(0, 80);
  return { loc, label };
}

const ref = z.number().int().min(1).describe("The number of the element in the last page summary");
const PAGE_RESULT = "Returns the page as text: its visible text and a numbered list of things you can click or type into.";

export const BROWSER_TOOLS = [
  tool({
    name: "browser_open",
    description:
      "Open a web address in your browser. " + PAGE_RESULT + " The user approves each website the first time. " +
      "Only public http and https addresses work; addresses on this Mac or the local network are blocked.",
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
      let page = await pageFor(ctx.bot.id);
      try {
        await page.goto(url.href, { waitUntil: "domcontentloaded" });
      } catch (e) {
        // The tab died while loading: try once more in a new tab before reporting a failure.
        if (!isCrash(e)) throw e;
        page = await pageFor(ctx.bot.id);
        await page.goto(url.href, { waitUntil: "domcontentloaded" });
      }
      return settle(ctx, page);
    },
  }),
  tool({
    name: "browser_read",
    description: "Read the page your browser is on now, for example after the user signed in or the page changed. " + PAGE_RESULT,
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => settle(ctx, (await current(ctx)).page),
  }),
  tool({
    name: "browser_click",
    description: "Click an element on the current page by its ref number. The user approves clicking and typing once per website. " + PAGE_RESULT,
    input: z.object({ ref }),
    summarize: (i) => `[${i.ref}]`,
    run: async (i, ctx) => {
      const { page, host } = await current(ctx);
      const { loc, label } = await target(ctx, page, i.ref);
      await allowSite(ctx, host, "act", `Click “${label || "element " + i.ref}” on ${page.url()}`);
      await loc.click();
      return settle(ctx, page);
    },
  }),
  tool({
    name: "browser_type",
    description:
      "Type text into a field on the current page by its ref number, replacing what is there. Set submit to press Enter after. " +
      "Password, one-time-code and payment fields are refused: ask the user to fill those themselves. " + PAGE_RESULT,
    input: z.object({ ref, text: z.string().max(5000), submit: z.boolean().default(false) }),
    summarize: (i) => `[${i.ref}] ${i.text.slice(0, 80)}`,
    run: async (i, ctx) => {
      const { page, host } = await current(ctx);
      const { loc, label } = await target(ctx, page, i.ref);
      if (await isSecretField(page, i.ref)) {
        throw new Error("That is a sign-in or payment field. Only the user can fill it: ask them to use “Take control” in the Computer panel, then continue when they say so.");
      }
      await allowSite(ctx, host, "act", `Type “${i.text.slice(0, 200)}” into “${label || "field " + i.ref}”${i.submit ? " and press Enter" : ""} on ${page.url()}`);
      await loc.fill(i.text);
      if (i.submit) await loc.press("Enter");
      return settle(ctx, page);
    },
  }),
  tool({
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
  tool({
    name: "browser_key",
    description: "Press a key on the current page: scroll with PageDown or PageUp, or press Enter, Escape or Tab. " + PAGE_RESULT,
    input: z.object({ key: z.enum(["PageDown", "PageUp", "Enter", "Escape", "Tab"]) }),
    summarize: (i) => i.key,
    run: async (i, ctx) => {
      const { page, host } = await current(ctx);
      if (i.key !== "PageDown" && i.key !== "PageUp") await allowSite(ctx, host, "act", `Press ${i.key} on ${page.url()}`);
      await page.keyboard.press(i.key);
      return settle(ctx, page);
    },
  }),
  tool({
    name: "browser_back",
    description: "Go back one page in your browser's history. " + PAGE_RESULT,
    input: z.object({}),
    summarize: () => "",
    run: async (_i, ctx) => {
      const { page } = await current(ctx);
      await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
      return settle(ctx, page);
    },
  }),
];
