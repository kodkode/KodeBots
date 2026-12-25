// What a paired phone may ask for. This file imports nothing, so the security check can read it as plain data.
//
// The phone door serves a route only if its name is in PHONE_ALLOW. Every other route in api.ts must be
// named in PHONE_DENY with its reason, so a new route is a decision somebody made, not something that
// slipped through: scripts/security-check.ts fails if a route is in neither list or in both.

/** Routes a paired phone can use. A few answer a phone more narrowly than the Mac (see `who` in api.ts). */
export const PHONE_ALLOW = new Set([
  "state",            // Bots, groups and settings to show. Connectors are cut down to name and status.
  "bots.get",         // one chat, newest part first, with long tool output cut
  "bots.read",
  "bots.messages",    // marked "via iPhone"
  "bots.stop",
  "hold",             // stop every Bot and hold all routines, and resume: the phone can already stop each Bot and pause each routine
  "bots.reset",       // start a new conversation
  "bots.patch",       // a Bot's details, and what it may do. The phone app asks for Face ID before the risky ones.
  "bots.primary",
  "bots.checkin",       // the Primary Bot's daily check-in: on or off, and when
  "bots.duplicate",
  "bots.delete",
  "bots.create",
  "bots.connectors.put", // which of the already connected apps a Bot may use; adding a connector stays on the Mac
  "approvals.decide", // allow once or deny; "always" is refused
  "bots.routines.create", "routines.patch", "routines.run", "routines.delete",
  "pages.get", "pages.put", "pages.delete",
  "pages.versions", "pages.version", "pages.restore", // what a Page held before, and putting that back: the phone can already write Pages
  "pages.live", // reads a Page's live values, each through a tool the person already lets that Bot always use: no new power
  "pages.call", // one call in a connected app that the Page holds a button for, after the person saw all of it and chose Run: an "allow once"
  "pages.button", "phoneRequests.open", "phoneRequests.claim", "phoneRequests.answer", // runs a routine the Page holds a button for; the phone could already run any routine (routines.run)
  "pages.share", "pages.unshare", // a read-only link to a Page, through the tunnel. The phone app asks for Face ID before making one.
  "memory.delete", "rules.delete", "skills.delete",
  "bots.memory.create", "memory.patch", // a Bot's notes, written by you; the phone can already change its job
  "groups.create", "groups.get", "groups.patch", "groups.delete", "groups.messages", "groups.read", "groups.stop",
  "bots.upload",        // a photo or file to attach to a message; it lands in the workspace's uploads folder
  "bots.avatar.get", "bots.avatar.put", // a Bot's picture
  "secureForms.answer", // type a login for a Bot's sign-in form. Saving it to the vault is refused: the vault stays on the Mac.
  "files.get",          // read-only look at the Bots' workspace: folder listings and the start of a text file. Hidden files and Library are left out.
  "files.raw",          // one whole file from the workspace, up to 100 MB, to open or share; hidden files and Library are left out
  "files.image",        // an image from the workspace, for a chat or the file viewer; hidden files and Library are left out
  "bots.seen.shot",     // the picture on a link card: a page a Bot's browser opened, as it looked then
  "bots.browser.shot",  // the latest picture of what a Bot's browser shows
  "usage",              // how many tokens the Bots used, read-only
  "search",             // finds messages and Pages by their words; the phone could read all of them already
  "today",              // what waits for an OK, routine runs, latest replies and Pages, read-only
  "record",             // what the Bots did and how each approval was answered, read-only and without what a step printed; the phone can read those chats already
  "rules.list",         // what the Bots may do without asking; the phone reads it per Bot already, and may take one back (rules.delete), never add one
  "items.react",
  "items.retry",        // the message or routine that ended in an error, or a run you stopped, taken up again
  "items.send", "items.remove", // send again, or take out of the chat, a message of yours that no Bot has read yet
  "items.now",          // hand a waiting message of yours over at the next step
  "teams.create",
  "bots.template",      // a Bot's job, look and routines as a template to share; never memory, chats, logins or webhooks
  "bots.import",        // a Bot from a shared template: network and browser off, routines paused. The phone app asks for Face ID.       // a ready-made team: a few Bots and their group chat, like creating each Bot        // the person's reaction on a chat message
  "bots.library", "bots.library.pin", // a Bot's Library: its Pages, pictures, files and links, and which are pinned. Hidden folders are left out.
  "bots.unread", "groups.unread",     // "Mark as unread"
  "questions.answer",   // pick an answer on a question card: it is sent as your message
  "suggestions.decide", // add or dismiss a routine a Bot suggested; adding one is what creating a routine already allows
  "groups.upload",      // a photo or file sent to a group chat; it lands in the workspace's uploads folder
  "settings.put",       // about you, the daily cap, rollover size and Auto Review rules. The Mac's own look is not a phone's to change.
]);

/** Routes that stay on the Mac for good, and why. */
const MAC_ONLY: Record<string, string> = {
  "providers.create": "a new provider address would send conversations and a key to whatever host it names",
  "providers.key.put": "model keys",
  "providers.delete": "goes with adding one, and takes its key along",
  "images.get": "which image model makes pictures is chosen on the Mac, with the model keys",
  "images.put": "which image model makes pictures is chosen on the Mac, with the model keys",
  "vault.list": "saved logins", "vault.create": "saved logins", "vault.patch": "saved logins", "vault.delete": "saved logins",
  "connectors.create": "a command connector runs a program on the Mac, outside the sandbox",
  "bots.connectors.reads": "lifting it would let a Bot change things in an app; a phone may take permissions back, not widen them",
  "connectors.delete": "connector setup", "connectors.test": "starts a sign-in that finishes in the Mac's browser",
  "channels.get": "channel setup", "channels.put": "channel tokens and mailbox passwords", "channels.pair": "channel setup", "channels.delete": "channel setup",
  "presence.put": "says you are at the Mac, which keeps phones quiet; a phone saying it would silence your notifications",
  "phone.get": "a phone must not manage phones", "phone.put": "a phone must not manage phones",
  "phone.pair": "a leaked token must not be able to pair more phones", "phone.devices.delete": "a phone must not remove other phones",
  "computer.reset": "wipes the Bots' workspace", "browser.signout": "signs the Bots' browser out everywhere",
  "browser.mode": "shows a window on the Mac's screen",
  "backups.get": "where backups are kept on the Mac", "backups.create": "copies the keys, push key and tunnel sign-in",
  "backups.reveal": "opens Finder on the Mac's screen", "files.reveal": "opens Finder on the Mac's screen", "teach.start": "records on the Mac's screen", "teach.stop": "records on the Mac's screen",
};

/** Routes the phone app does not use yet. Each moves to PHONE_ALLOW with the screen that needs it. */
const NOT_YET = [
  "files.kept", "files.kept.get", "files.kept.restore", "files.kept.delete", // earlier versions of files: the iPhone app has no screen for them yet
  "importMemory", // pasting another assistant's memory in is a desktop job; nothing on the phone uses it
];

export const PHONE_DENY = new Set([...Object.keys(MAC_ONLY), ...NOT_YET]);

/** Live events a phone is sent. Others (phone pairing, connector sign-ins, the Mac's browser) are not its business. */
export const PHONE_EVENTS = new Set(["item", "removed", "read", "status", "delta", "activity", "phone_request"]);

/** A chat item as a phone gets it: the same shape as on the Mac, with very long text cut so a chat stays light. */
export function trimForPhone<T extends { data: any }>(item: T): T {
  const d = item.data;
  if (!d || typeof d !== "object") return item;
  const data = { ...d };
  delete data.touched; delete data.back; // files to put back: the iPhone app has no button for it yet
  if (typeof data.output === "string" && data.output.length > 20_000) { data.output = data.output.slice(0, 20_000); data.outputTruncated = true; }
  if (typeof data.text === "string" && data.text.length > 50_000) data.text = data.text.slice(0, 50_000);
  return { ...item, data };
}
