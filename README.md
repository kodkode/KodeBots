# KodeBots

Personal AI teammates ("Bots") that run on this Mac. Each Bot has a name, a job, a model you choose,
its own memory, and a sandboxed workspace folder to do work in.

Formerly called BotClaw. The project folder, the iPhone bundle identifier and the Keychain item keep the old
name so that existing data and the installed app carry on working.

## Run

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:8787. Needs Node 24+ (uses built-in SQLite and runs TypeScript directly) and macOS
(the sandbox uses `sandbox-exec`).

## Models

Open **Models & keys** to paste an API key. Each Bot picks its own provider and model.

- **Claude**: the official Anthropic SDK (`server/providers/anthropic.ts`).
- **OpenAI, xAI Grok, OpenRouter, Ollama, anything OpenAI-compatible**: one adapter
  (`server/providers/openai-compat.ts`). Add more under "Add another provider" with a base URL.
- **Mock**: a scripted stand-in that needs no key, for trying the app out.

To add a provider with its own API shape, implement `ProviderAdapter` in `server/providers/types.ts`.

## How it works

- `server/agent.ts`: the agent loop. Calls the model, runs the tools it asks for, shows approval cards.
- `server/tools.ts`: what a Bot can do: shell, files, memory, skills, routines.
- `server/search.ts`: the `web_search` tool. Each search is a small Claude request of its own (`claude-haiku-5-5`)
  with Anthropic's web search on, so it works for a Bot on any model and needs the Claude key. It asks first, costs about
  a cent plus tokens, and counts toward the daily cap. `BOTCLAW_SEARCH` points tests at a stand-in.
- `server/pages.ts`: saving Pages, and the earlier versions kept each time one changes (30, plus your own latest).
- `server/work-routes.ts`: the web routes for Pages, memory notes, whole files and "Try again". They are part of the
  list in `server/api.ts`, in a file of their own because Bitdefender took `api.ts` for a virus with them in it.
- `server/sandbox.ts`: shell commands run under a macOS sandbox profile. They can read and write only
  `data/workspace`. Your home folder, this app's code, its database and saved keys are not readable.
  Network is off per Bot unless you turn it on.
- `server/browser.ts`, `server/browser-tools.ts`: the Bots' web browser. It drives Playwright's Chrome for
  Testing (installed in `data/browsers` by `scripts/release.sh`), not the installed Google Chrome, on its own
  profile (`data/browser-profile`, not your Chrome profile), hidden unless you click "Take control". It has
  its own app ID, so AppleScript that addresses your Chrome by ID (`application id "com.google.Chrome"`) never
  reaches it. AppleScript that names "Google Chrome" still can while it is running.
  All of its traffic goes through a filtering proxy inside the app that refuses this Mac and the local
  network. The browser is off per Bot by default; each website is approved by hostname, separately for
  reading and for clicking or typing. Bots cannot type into password, one-time-code or payment fields.
  The browser does not stay open: a Bot's tab is closed after 10 minutes without use, and when no tab is left
  Chrome itself exits, with its cookies saved first. The next browser step opens it again.
  Hidden or visible, it tells websites the same thing about itself: the ordinary Chrome it is, with this Mac's
  language and time zone, and without the marks of a hidden, automated browser that sites turn away. Each Bot
  has one tab: a link that would open a new tab opens in that tab instead. When a site still answers with an
  "are you a robot" check or a refusal, the Bot is told so in plain words and told to stop; it never solves
  such a check. In a Bot's own chat a card then offers to show you the check: allow it (on the Mac only) and the
  page opens in a window until you have passed it, for five minutes at most, and the Bot goes on. You can also
  pass it with "Take control". Either way the browser remembers. A check that comes up over a page that had
  already arrived does not hide its text from the Bot, which may read it but not click. The proxy tries
  every address of a site, IPv4 first, and still refuses a name if any of its addresses is local.
  For development only: `BOTCLAW_CHROME` names another Chrome to run, and with `BOTCLAW_TEST_PAGES=1` names
  under `.botclaw-test.example` lead to the made-up test address 203.0.113.1.
- `server/connectors.ts`, `server/connector-tools.ts`: connectors to apps and services through MCP servers,
  either a remote URL (fixed token header, or OAuth sign-in) or a command run on this Mac. Only you add
  connectors, under "Connectors"; tick them per Bot under Details. Every call shows an approval card with the
  connector, the tool and the full arguments. Secrets are stored encrypted in `data/secrets.enc` and removed from
  anything shown to a model. A command connector runs with your own access, outside the Bots' sandbox.
- `server/scheduler.ts`: routines (every N minutes, daily at a time on every day or on chosen days, once on a
  date, or when a local webhook is called with the routine's key). Unattended runs stop at the daily spending cap (dollars, see `server/costs.ts`). Their approval cards wait 30 minutes,
  then expire. Saved "always allow" answers and Auto Review (if switched on for that Bot) do apply to
  routines and webhooks; they never apply to work started by another Bot's message.
- `server/vault.ts`: saved website logins for the Bots' browser, in the same encrypted file as the keys.
  Passwords are write-only. The `browser_sign_in` tool fills the login saved for the page's exact site (https
  only), after a card naming the site and account, or asks you through a Secure Form in chat. The model never
  sees or chooses a password; every tool result is scrubbed of known passwords. Not available to work started
  by another Bot. No payment cards.
- `server/channels.ts`, `server/mail-auth.ts`: talk to Bots from Telegram (long polling), Slack (Socket Mode)
  or email (a dedicated IMAP/SMTP mailbox). Chat apps are paired with a one-time code; email is accepted only
  from listed addresses that the mail provider authenticated. Approvals are never answered over a channel.
  Nothing is exposed to the internet: all three connect outward.
  Photos and files sent with a message come along: Telegram photos (with or without a caption; an album is one
  message), documents, videos, audio and voice messages; files in a Slack direct message (the Slack app needs the
  `files:read` bot scope for these); email attachments and pictures shown inside the mail. They are saved in the
  workspace's `uploads` folder like a file attached in the app, at most ten a message and 20 MB each, and only
  after the sender was checked: nothing is fetched or stored for anyone but the paired chat or the allowed,
  verified address. Whatever does not arrive (too large, could not be fetched, a missing Slack permission, a poll)
  is named in a reply to you and in the message the Bot gets. Replies to a channel are still text only.
- `server/api.ts`: every route the app answers, each with a name. Two doors lead to it. `server/index.ts` is
  the web server on this Mac, which serves all of them to this Mac's own browser tabs.
- `server/mobile.ts`: phone access for the iPhone app in `ios/`. A separate HTTPS listener (main port + 10),
  off by default, for paired phones on the same network. The phone pins the Mac's certificate fingerprint
  from pairing; each phone has its own token (only a hash is stored) and can be removed. It serves
  `/m/api/...`, the same routes as the Mac's interface, but only those named in `server/phone-policy.ts`:
  today Bots (list, chat, create, set up, delete), group chats, routines, Pages, memory, saved permissions
  and skills, stop, new chat, allow once or deny, photos and files sent with a message, Bot pictures,
  sign-in forms, a read-only look at a Bot's browser and the workspace, usage, and a few settings (about
  you, the daily cap, rollover size, Auto Review rules; not the Mac's appearance). Keys, the vault, connector and
  channel setup, phone pairing and anything that wipes data or needs the Mac's screen are listed there as
  Mac-only for good. A phone cannot give an "always allow", and cannot save a login to the vault: it can
  type one for a single sign-in. By the owner's choice it can change what a Bot may do (browser,
  network, Auto Review, which connected apps it uses); the phone app asks for Face ID first, which stops
  a slip or a borrowed phone, not a stolen pairing token.
  Away from home, the same door is reached through a Cloudflare tunnel of KodeBots' own
  (`scripts/tunnel.sh setup bots.your-domain.com`; everything it makes is in `data/tunnel/`, plus one DNS
  record, and other tunnels on the Mac are not touched). The tunnel's program hands requests to a third
  listener on this Mac only (main port + 11), which exists while phone access and "Reachable from away"
  (Settings, Phone) are on. It answers only for the tunnel's address, only over https and only to a paired
  phone's token, serves the same named routes, and never pairs a phone: pairing stays at home, where the
  phone can check the Mac's certificate. The phone learns the tunnel address from the Mac over that pinned
  connection, tries the Mac directly first and uses the tunnel when it is not in reach. The trade: at home
  nothing but the phone and the Mac can read the traffic; through the tunnel Cloudflare decrypts it at its
  edge, so it could read chats and a login typed into a sign-in form. There is no rate limit on wrong
  tokens (a token is 32 random bytes, and a limit strangers could fill would lock the owner out).
- `server/pictures.ts`: pictures in a conversation. When a step saves or downloads an image into the workspace,
  or a reply names one that is there, its workspace path is stored on the chat item and the Mac and the phone
  show it. `/api/files/image` serves a workspace file only if its bytes are a PNG, JPEG, GIF or WebP, with
  that fixed type; a phone is not served images from hidden folders. Image links to the internet are never
  loaded by either app.
- Pictures a Bot sees (`server/pictures.ts`, `server/uploads.ts`). The pictures among a message's files are shown
  to the model itself when the Bot's run starts, in its own chat and in a group chat alike: up to eight a message.
  Each is made ready first: at most 1568 pixels on its long side, as a JPEG unless it is small already, and HEIC,
  TIFF, BMP and AVIF are converted. macOS's own `sips` does this, inside the Bots' shell sandbox when it runs there
  and otherwise on the one temporary copy the app wrote (`BOTCLAW_SIPS` points tests at a stand-in). A HEIC photo
  is also saved as a JPEG when it is uploaded, so the chat shows it. A picture that cannot be shown is never left
  out silently: the message the model gets names it and says why. The `view_image` tool shows a Bot any picture in
  the workspace, and a step may return pictures with its text (`Tool.run` may answer `{ text, images }`): Claude
  gets them inside the step's result, the OpenAI format in a message from the app after the results.
- Pictures in a long conversation (`server/providers/pictures.ts`). A request carries at most twenty pictures:
  older ones are replaced, in that request only, by a line that says a picture was there; the stored history is
  not changed. If a service refuses a request that holds pictures (a model that cannot see, or a picture it will
  not take), the request is sent once more without them and the chat says the answer was written without seeing
  them, instead of the conversation failing on every message from then on.
- `server/team-tools.ts`: Bot-to-Bot messages (one hop only: a Bot woken by a Bot cannot hand work on) and Pages.
- Auto Review (on for new Bots, switchable per Bot): a model checks each action before it runs and lets low-risk ones
  through; everything else, and any failed or unclear check, still shows a card. Rules are under Settings.
  For a routine, the check is made against that routine's own instructions (creating a routine always asks
  you), not against your latest chat messages; a webhook's payload is never treated as your request.
- `server/index.ts`: local web server. Listens on 127.0.0.1 only and rejects requests from other sites.
- `data/`: database, saved keys and the workspace. Not for version control. Saved keys and connector
  tokens are in `secrets.enc`, encrypted with a key held in the macOS Keychain (the item is still named "BotClaw", from before the rename). Deleting
  that Keychain item makes the file unreadable; you would then delete it and enter your keys again.
- `server/costs.ts`: what model calls cost. Each call is priced when it is recorded, by the Bot's model, from
  Anthropic's list prices built into the file (input, output, prompt-cache writes at 1.25 times input, cache reads),
  and the dollars are kept per Bot and day, and per routine run. Local models (Ollama) and the stand-in are free;
  other providers' models are priced only once you give their price under Settings, Usage, and until then their
  tokens are shown as unpriced and not counted in dollars; instead unattended work stops for the day after
  2,000,000 of them (the app's old token cap). The daily cap is in dollars for all Bots together (default $5;
  0 means none). Past 80% of it, and again when it is reached, the Mac's window shows a notice and phones get a
  push with fixed words, once a day each. Usage recorded before this was priced once, by each Bot's current
  model, with cache writes priced as plain input: an estimate. The provider's own bill is the final word.
- `server/backup.ts`: a backup every night (2 to 6 am, or as soon as the Mac is awake once the last is
  over 36 hours old) into `~/Library/Application Support/KodeBots/Backups/<date time>/`, outside `data/` so
  losing that folder does not lose them. It holds the database (a consistent copy made while the app runs),
  `secrets.enc` (still encrypted; it opens only with this Mac's Keychain item), the push key, the tunnel's
  sign-in, the phone certificate, Bot pictures, the Bots' browser cookies and the workspace (without symlinks,
  tool caches or files over 100 MB). Left out: the browser profile. Seven days are kept,
  and always the newest three. Settings, Backups shows them and has "Back up now"; each backup has a
  "HOW TO RESTORE" note. The folder is readable by you only. A development copy (`BOTCLAW_DEV=1`) keeps its
  backups in its own data folder instead (`BOTCLAW_BACKUPS` overrides both). Backups stay on the Mac and are not offered
  to phones.

## Not built yet

Messaging channels, meeting bots, voice,
and team sharing. (This early list is superseded by Status below.)

## Browser limits

- Bots see pages as text: the visible text, a numbered list of controls, and the pictures on the page with
  their descriptions and addresses. That includes up to five visible frames and what components keep inside
  themselves (open shadow roots). Long pages are shown a part at a time, around what is in view (12,000
  characters, 200 controls). When the text is not enough (product photos, a chart, a layout) the `browser_look`
  tool shows the Bot the part in view as a picture; a page that shows a saved password in plain sight is not
  shown that way, because a picture cannot have it taken out. Drag-and-drop and closed shadow roots are out of reach.
- Sites can still refuse the browser: for the address it comes from, for how it behaves, or with a check only
  a person can pass. The Bot then says so instead of retrying.
- Once you sign in to a site through "Take control" and allow clicking and typing there, a Bot acts as you on
  that site. It is told to ask in chat before sending, buying, deleting or changing settings, but that is an
  instruction to the model, not an enforced block. Use "Allow once" rather than "Always allow" on sites that matter.
- Approval to read a site controls what comes back to the Bot, not every request: a link or redirect from an
  approved site reaches the next site before its card appears.
- Sign-ins are kept in `data/browser-profile` and `data/browser-cookies.json` (saved every 20 seconds while the
  browser is in use, and when it closes). Delete both to sign out everywhere.
- "Take control" opens a "Google Chrome for Testing" window, and is only available while no Bot is working.
- Sites decide for themselves whom they check, by the network and the visits before as much as by the browser:
  AliExpress does it now and then in an ordinary Chrome too. No setting here stops that. The card for passing a
  check is not offered to routines, groups or work another Bot started, nor while another Bot is browsing.
- A page a Bot left open is closed 10 minutes after the Bot stops, and the browser with it once no page is
  left. Sign-ins survive (cookies are saved on that close), but anything else on the page does not: a form
  half filled in, or where the Bot had scrolled to. The Bot's next step starts on a new, blank tab. Nothing is
  closed while any Bot is working, while the "Take control" window is open, or while a task is being recorded.

## Connecting apps

"Connect apps" in the sidebar lists them. **Notion, Todoist, Linear and monday.com** need one press: KodeBots registers
itself with the service, you sign in on the service's own page, and then choose which Bots may use it. Their addresses,
and that they let an app register itself, are from their own developer pages (December 2026, read as search summaries);
the whole path has been run against a stand-in (`scripts/sign-in-stand.ts`), **not against the real services yet**.
Asana was left out because it does not let an app register itself; Canva and Stripe because their pages left it unclear.

### Gmail, Google Calendar and Slack

None is connected out of the box. As of November 2026 each has a hosted MCP server, and all three use
OAuth sign-in without self-registration, so you need your own OAuth client first:

| Service | Server URL | You need |
|---|---|---|
| Gmail | `https://gmailmcp.googleapis.com/mcp/v1` | An OAuth client ID and secret from a Google Cloud project |
| Google Calendar | `https://calendarmcp.googleapis.com/mcp/v1` | The same Google OAuth client |
| Slack | `https://mcp.slack.com/mcp` | A Slack app's client ID and secret |

Set the client's redirect address to `http://localhost:8787/oauth/callback`. In KodeBots, press "Set up…" beside the app (or add a
web address yourself), open "Sign-in (OAuth) options" and paste the client ID and secret, then click
"Connect and list tools" and follow the sign-in link. This path has not been run against the real services yet.

## Other limits

- The shell sandbox blocks reading files and listing folders outside the workspace, but a command can still
  tell whether a file exists at a path it guesses (its name and size, not its contents).
- With shell network on, a Bot's commands can reach the internet and other devices on your local network,
  but not this Mac itself.
- Connector results pass on text only; images and files a tool returns are left out.

## Development

- Your own copy runs with `npm start` on port 8787: it builds the interface and serves that fixed build.
- A separate development copy: `BOTCLAW_DEV=1 BOTCLAW_DATA=/some/scratch/dir PORT=8790 node server/index.ts`.
  With `BOTCLAW_PHONE_LOCAL=1` its phone access answers on this Mac only, which is all a simulator needs.
  It has its own data folder, so testing never touches real Bots or keys.
- `BOTCLAW_BROWSER_IDLE_MIN` sets how many minutes the Bots' browser may sit unused before it is closed
  (default 10; fractions work, for testing).
- `scripts/security-check.ts` re-tests the sandbox, the web server guards and the browser address filter
  against a running development copy. Run it after changing anything in `server/`.
- `scripts/behaviour-check.ts` does the same for messages that wait their turn, schedules, fresh runs, read marks,
  trying again, Page history, memory, files and web search (it needs the copy started with
  `BOTCLAW_SEARCH=http://127.0.0.1:8963`, as `.claude/launch.json` does).
- `DESIGN.md` is the visual reference the interface follows.

## Status (kept current)

Built (second batch): git; avatars and screens redone from real app screenshots (see DESIGN.md); password
vault with Secure Forms; channels (Telegram tested against a stand-in; Slack and email untested live);
start at login from a released copy.

Built (third batch): voice chat in the browser (speech recognition and synthesis; the microphone path is
untested because the test browser blocks it); teach a task (record a demonstration in the visible browser,
review the steps, the Bot drafts a skill; saving any skill now always asks). Also group chats (`server/groups.ts`: two to six Bots, @Name and @everyone, turn passing
capped at four Bot-started turns per user message, cards only in a Bot's own chat).

Built: Bots, chat with step trace, sandboxed shell and files, approvals, memory, skills, routines (schedule
and webhook, with run history), browser, connectors (MCP, OAuth), encrypted keys, usage tracking with a daily
cap on unattended work, message queueing, attachments (images are shown to the model), @ mentions, Bot-to-Bot
messages, primary Bot, "About you", memory import, Pages, Auto Review with custom rules, templates, sidebar
(pinned tiles, sections, hidden Bots, avatars, right-click menu), search palette, settings panes, light and
dark themes, desktop notifications, voice input where the browser supports it.

Interface limits: Bot-written images are shown as links, never loaded. Keyboard shortcuts are limited to what
a browser tab allows (Cmd+K search, Cmd+B compact sidebar, Cmd+I focus the message box).

Not built: WhatsApp (skipped for now), payment cards in the vault, voice
meeting bots (needs a speech-to-text service and an account for the bot), team sharing.

WhatsApp: skipped for now by choice (official route needs a business number and a public address; the
unofficial one risks a ban).

Built (December 23, second batch from the review of both apps):
- iPhone: any file from the workspace opens on the phone (PDF, recording, zip and whatever else iOS can show) and can be shared
  or saved, up to 100 MB. Files are fetched whole over the same pinned connection; hidden files stay on the Mac. On
  the Mac a file has "Show in Finder"; it is never opened from the app, since what a Bot made could be a program.
- Web search for Bots on any model: `server/search.ts`, above. The Mac's card also offers "Always allow web searches".
  Auto Review, where it is on, may answer the card.
- "Try again" on an error, while it is the last thing in the chat. The Bot carries on from where it stopped; a routine
  runs again. "Edit and send again" puts one of your messages back in the message box and sends it as a new message (the old
  one stays). One the Bot has not read yet is taken out of the chat instead.
- Earlier versions of a Page: read one, and restore it. What it replaced is kept too, so a restore can be undone.
- Memory: add a note and change one, in both apps. A Bot can replace a note or remove a wrong one.
- Fixed on the way: on the iPhone the message field sat behind the keyboard after coming back to a chat left with the
  keyboard up; the server stopped if another program held the database for a moment (it now waits up to five seconds).
- The Bots' tools changed, so each Bot starts a new conversation at its next message (memory carries over).
Tested on the test copy with the test model, the Mac interface in a browser and the iPhone 18 Pro simulator, and with
both check scripts in full. The search service was a stand-in on this Mac.
Not tested: a real web search; "Show in Finder" was sent without an error but the Finder window was not looked at;
files on a real iPhone or away from home; a video or a locked PDF; the Mac app's own window.

Built (December 23, first batch from the review of both apps):
- Messages sent while a Bot works are no longer lost. They sit at the end of the chat as "Waiting for … to finish" with
  Remove. Stop leaves them as "Not sent" with Send and Remove. After a restart, those from the last hour are sent and
  older ones are marked "Not sent".
- Routines can run on chosen days of the week, or once on a date (it then switches itself off and reads "finished"; a
  later date switches it on again). A Bot can set these from chat too, and is now told today's date and the time.
- "Start fresh each run" on a routine: each run starts a new conversation, without the chat, so its cost does not grow
  with the chat. Memory and Pages are still there, and the chat is told what the last run reported. Off by default,
  also on every routine made before this.
- Claude Opus 5.6 and Sonnet 5.6 are in the model list with their prices. Opus 5.6 needs an Anthropic organization with
  30-day data retention. Bots keep the model they have.
- Read marks: a reply counts as read only when its chat is in front of you (not behind Today, in an unfocused window or
  with the phone app in the background), "Mark as unread" holds until you open the chat, and both apps update together.
- Mac: after its live connection drops, it fetches what it missed. `@` finds names in Hebrew and any other alphabet, and
  email drafts in Hebrew start from the right. Sending while dictating ends the dictation (iPhone too).
- iPhone: an approval card shows up to 16 lines, then "Show all of it". A save that fails keeps what you wrote (Pages,
  a Bot's setup, routines, review rules) and says "Not saved: can't reach your Mac", also on sheets.
- The Bots' tools changed, so each Bot starts a new conversation at its next message (memory carries over).
Tested on the test copy with the test model, the Mac interface in a browser and the iPhone 18 Pro simulator: each item
above except the ones below, both check scripts in full, and the release script's "a Bot is working" stop on its own.
Not tested: a call to the real 5.6 models; a full release with the new stop; sending while
dictating on the iPhone, and with real speech on the Mac (there it was scripted); the Mac app's own
window (the same interface was tested in a browser).

Built (December 12, Grok Bot features, round 8):
- A Bot can create a picture (`server/images.ts`, the `create_image` tool), as Grok Bot does: ask for a picture, an
  illustration or an image and the Bot writes the description, you OK it, and the picture appears in the chat and
  in the Bot's Library. Shapes are square, wide (16:9), tall (9:16), landscape (4:3) and portrait (3:4), the same
  five as Grok Bot's. A Bot can build on up to four pictures from the workspace (ones you sent are under
  `uploads/`), to edit one or use it as a reference.
  - The picture is made by an image model at OpenRouter, with the OpenRouter key saved under Models & keys, and is
    charged to that OpenRouter account. Which model is chosen on the Mac: Settings › Models & keys › Pictures, a
    list of OpenRouter's image models, or Off. Until you choose, it is `google/gemini-3.1-flash-image`. Like the
    keys, this is set on the Mac only; the phone cannot read or change it.
  - It asks every time, with a card that shows the description, the shape, any pictures it builds on, and which
    model at OpenRouter gets them. On the Mac the card also offers "Always allow creating pictures" for that Bot
    (listed under the Bot's saved permissions as "Create pictures, without asking", where it can be removed); the
    phone offers only Allow once and Deny. Auto Review never answers this card: it spends money.
  - What OpenRouter says a picture cost is recorded for the Bot and counts toward today's spending and the daily
    cap; over the cap, no picture is made. One run makes at most four.
  - Nothing is loaded from an address the service sends back: the picture is asked for as bytes. Only a PNG, JPEG
    or WebP of at most 15 MB is kept, judged by its first bytes, under `images/` in the workspace.
  - When it cannot be done the Bot is told why in words it can pass on: no key, switched off, the cap, a refusal by
    the service's content rules, no credit, a model that is not there, a busy or failed service.
  - Both apps show the card, the step ("Created a picture") and the picture, which opens in the viewer that was
    already there (save, share, copy). Nothing new was drawn.
  - This adds a tool, so at the release every Bot starts a new conversation ("The app's tools were updated…");
    memory carries over.
Tested in round 8, on the test copy with the test model, the Mac interface and the iPhone 18 Pro simulator, against
a stand-in for OpenRouter's image service on this Mac (`BOTCLAW_IMAGES` points the server at it):
- A request raised the card on the Mac ("Allow once", "Always allow creating pictures", "Deny") and on the phone
  ("Allow once", "Deny", "To always allow this, answer on the Mac."). Allowed from each, the picture appeared once
  in the chat in both apps, opened in the phone's viewer, and was listed in the Library; its file was under
  `images/` and $0.04 was added to the Bot's spending for the day.
- What was sent to the service: the model, the description, one picture, the shape, a request for bytes, and the
  key (a made-up key saved in the test copy arrived in the request; Settings then showed "On"). No name, address
  or anything else about you.
- Five pictures in five separate requests were all made, so the four-a-run limit does not add up across runs.
- Against the real OpenRouter, without a key and without making anything: its public list of image models was
  read by the app's own code (67 models, the default among them), and a request with no key was answered 401 in
  the error shape the code reads.
- A request that builds on a picture listed it on the card and sent it; a text file as a reference, and a path
  outside the workspace, were refused before any card.
- A content refusal, no credit, a failed generation and an answer that was not a picture each came back to the Bot
  as a failed step with the reason, and no picture was shown.
- "Always allow creating pictures" on the Mac: the next picture was made without a card and the Bot's details
  listed the permission; removing it brought the card back.
- Settings › Models & keys › Pictures listed the models, changing it changed the model on the next card, Off made
  the Bot say pictures are switched off, and a made-up model name was refused.
- The security check passed in full with a new case (a picture asks first and a phone cannot make that standing;
  the two settings routes are refused to a phone with the other Mac-only routes).
Not tested in round 8: **a real picture from OpenRouter** (it would have spent your money; the request follows
their documentation of December 12 and the stand-in answers in the documented shape), a real model choosing the
tool and writing the description, the daily cap stopping a picture, a fifth picture inside one run being refused,
and a routine making one (with no standing permission its card waits for you, like any other card).
A picture asked for over Telegram, Slack or email is made the same way and is in the app; replies to a channel
carry text only, as before, so the picture itself is not sent there.
Not built: video creation (Grok Bot makes short clips; it is slow, costlier, and works as a job that is checked
on later, so it is its own piece of work), image models from providers other than OpenRouter, and a price on the
card before you answer (OpenRouter prices some models per picture and others per token).
Left out on purpose, on the owner's word (December 12): CarPlay and an iPad layout ("maybe in the future"), and
voice chat (below).

Fixed (December 19): the Bots' browser closes when idle (`server/browser.ts`; it is the server's, so it
covers the Mac interface and the iPhone app alike). Before, Chrome for Testing and every Bot's tab stayed open
for the life of the server: it ran from December 17 to 19 and reached about 4 GB, mostly from the page Gekko's
daily routine left loaded, whose tab had crashed seven times since December 11.
- Tested on a throwaway data folder with the idle time set to six seconds: the browser stayed open while a Bot
  was marked as working and while the window was visible, closed once idle, wrote its log line, and a
  session-only cookie was saved and came back on the next launch.
- Security check, with the stand-ins for pictures, Apple and app watches switched on: 123 checks pass and 1
  fails, the same one as in round 12 below. The vault sign-in check printed its "skipped" line even with
  `BOTCLAW_TEST_PAGES=1`; why was not found.
- On the real copy, December 20: the routine ran at 08:00 and the log shows the browser closed at 08:11, with
  no Chrome for Testing process left.
- Not tested: that nothing closes during a recording or while a launch is pending (the code holds off, but no
  test exercised it). Not checked: whether an open browser panel in the interface notices that its tab was
  closed, since the close sends no event to the interface.

Built (December 13, Grok Bot features, round 12), in the Mac interface and the iPhone app alike:
- Live values on a Page, as in Grok Bot ("numbers that update from your connected apps when someone opens the
  page"). Ask the Bot for it; it writes a ```live block holding a label, the app's name, a tool, its arguments, the
  place of one field in the answer if needed (`path`, such as `issues.length`), and the value as it was when the
  Page was written (`web/src/page-button.ts`; the iPhone reads the same block in `Design/Markdown.swift`).
  - Opening such a Page asks once, at the bottom: "Allow live data" or "Keep snapshot" (Grok Bot's two words). Until
    you choose, and with "Keep snapshot", the Page shows the values saved with it. The choice is kept per Page on
    that device and is asked again when the Page is rewritten to read something else. It can be changed later:
    "Live data: on/off" in the Page's toolbar on the Mac, "Read live data" / "Show saved values" in its menu on
    the iPhone.
  - That choice is not what protects you. A Page is written by a Bot, with no card, possibly in a run that outside
    text started, and these reads happen just by opening the Page. So the server decides (`server/live.ts`): a value
    is read only through a tool you have already answered "Always allow" for, for that Bot, in an app that is
    switched on for it, and never through a tool the app says changes things. A Page can therefore read nothing its
    Bot could not already read by itself in chat. Every other value keeps its saved value, with the reason in small
    grey words under it: "not always allowed", "changes things", "not connected", "app is off", "no answer",
    "nothing at that place", "too many". Hover over the tile on the Mac, or tap the row on the iPhone, for the
    whole sentence.
  - An app's answer is text from outside. It is shown as one plain line of at most 60 characters, never as
    Markdown, never given to a model, and never written back into the Page (the saved value stays what the Bot
    wrote until the Bot writes the Page again).
  - Each value sits in a tile of one fixed size, so nothing on the Page moves when answers arrive. Values from a
    quick app show at once; a slow app's tile keeps saying "Reading…" and fills in when the app answers, for up to
    15 seconds, then says "no answer". Several values that read the same call make one call, answers are kept for
    a minute, and an app that answered late is not marked as broken.
  - After a Page button's call the live values are read again, past the kept answers, so a button can change a
    number on the Page, as in Grok Bot.
  - A Page shared by link shows the saved values, makes no call, and holds nothing of the call. At most 12 values
    per Page are read live.
  - The iPhone may read live values (`pages.live` in `server/phone-policy.ts`): it only reads through "always
    allow" answers that were given on the Mac.
  - `page_save`'s description changed to teach the Bot the new block, so each Bot starts a new conversation at its
    next message (memory carries over).
- "Open" on the chat step that wrote a Page now opens that Page, in both apps. Before, the Mac opened the list of
  Pages and the iPhone had no link there. If the Page was renamed or deleted since, the Mac opens the list and the
  iPhone shows no link.

Different from Grok Bot in round 12: only the text of xAI's "Pages" page was seen, which names the two choices and
says a shared link or a group chat "shows the values saved with it". How Grok Bot decides what a Page may read was
not seen; here it needs an earlier "Always allow", so a Bot must have used the tool once in chat, with that answer
on the Mac, before a Page reads it. That is stricter and one step more. Here a Page is opened from its Bot only; a
group chat has no link to a Page, so there is nothing to show there.

Tested in round 12, on the test copy with the mock model and a small test app of mine:
- The Bot saved a Page with nine live values and a button. Through the route: the three values with a standing
  permission and a right place came back ("7", "3", "Dana"); the app's hostile line came back as one capped line;
  the value with no "always allow", the one whose tool changes things, the one naming an app that is not
  connected, and the one with a wrong place came back with their reasons; the test app's log showed two calls for
  the four values that were read and none for the others. A second read came from the kept answers (no call);
  two forced reads in a row made one more call each tool, not two.
- With the app switched off for the Bot every value said "app is off" and no call was made; switched on again, the
  values came back.
- A value whose tool answers after 20 seconds: the other values came back in about a second, that one after 15
  seconds as "no answer", one call was made for it, and the app still showed as connected.
- The shared-link page showed the saved values, none of the tool names, places or arguments, and made no call.
- Mac: the question at the bottom with both choices; "Allow live data" swapped the values in with no tile moving;
  the reasons under the others, the whole sentence on hover; the button's call raised the number on the Page;
  after the Bot rewrote the Page to read one more tool the question came back; the slow value kept "Reading…"
  while the others were live; "Live data: off" brought the saved values back. "Open" on the chat step opened the
  Page.
- iPhone simulator: the same question, live rows, reasons shown whole, the sentence on a tap, the button's call
  raising the number, the choice remembered after the app was closed and opened again, the question again after
  the rewrite, the slow value reading while the others were live and then "no answer". "Open “Live test”" under
  the chat step opened the Page.
- Security check: three checks were added (what a Page may read live and that the rest makes no call; one plain
  capped line, the Page unchanged, a phone can read; a shared Page shows the saved value and nothing of the call).
  Result of the full run: 125 checks pass and 1 fails. The failing one is the new "a paired phone can read it
  too": the phone's request answered 200 but the check saw no values in it. Whether that is the check reading the
  phone's answer wrongly or the phone route returning nothing is not yet known. The iPhone simulator did read live
  values on screen. Not released until this is settled.

Not tested in round 12: a real model writing the block from an ordinary sentence, a real connected app (Linear,
Gmail), reading through the tunnel away from home, the Mac in the light theme and the iPhone in dark, and more
than 12 values on one Page.

Built (December 13, Grok Bot features, round 11), in the Mac interface and the iPhone app alike:
- A button on a Page can make one call in a connected app, as in Grok Bot ("a button that files this as a Linear
  issue"). Ask the Bot for it; it writes a ```button block holding the app's name, the tool and fixed arguments
  (`web/src/page-button.ts`; the iPhone reads the same block in `Design/Markdown.swift`). Routine buttons work as before.
  - Each press asks first, in the app's own dialog (a sheet on the iPhone), and the question is written by the app
    from the block, never from the label: the app, the tool, and every argument. A Page is written by a Bot, and a
    Bot that read a hostile web page could label a button "Refresh" that sends mail; the label cannot hide that.
    Arguments are at most 1,000 characters, so the question is read in one screen on the iPhone and in one short
    scroll on the Mac, and "Run" sits after the last argument, never beside a box that scrolls on its own. A
    bigger block is not a button; it stays visible as text.
  - No model takes part and nothing is remembered: "Run" is an allow-once for exactly what was shown. The press
    never reads or saves an "always allow".
  - The server (`pages.call` in `server/api.ts`) runs a call only if the Page, read again at that moment, still
    holds exactly that call (same app, tool and arguments, whatever the key order), and the app is switched on for
    the Page's Bot. It runs its own copy from the Page, not what the app sent. Otherwise it says why: "Linear
    isn't connected.", "Mailer isn't switched on for EA.", or that the Page no longer holds that button, and then
    the Page is shown again as it is now. A second press while the first is running is refused.
  - The app's answer shows for a few seconds at the bottom of the Page (secrets scrubbed, at most four lines), where
    it cannot push a button out from under a finger, and one grey line in the Bot's own chat records the press
    ("You pressed … : Mailer · send_email was called."). The Bot does not see the answer; ask it to read the app
    if it should.
  - A Page shared by link shows no buttons, as before. The iPhone may press these (it could already allow once).
  - `page_save`'s description changed to teach the Bot the new block, so each Bot starts a new conversation at its
    next message (memory carries over).
- Routine buttons now ask in the same dialog on the Mac instead of the system's plain box.

Different from Grok Bot in round 11: there, a button that acts in a connected app can also update a value on the
Page once the call succeeds, and a Page can read live numbers from connected apps when it is opened ("Allow live
data"). Neither was built in round 11; both came in round 12, above. Grok Bot's buttons do not work in a group
chat; here a Page is opened from its Bot only, and a group chat has no link to a Page.

Tested in round 11, on the test copy with the mock model and a small test app of mine:
- The Bot saved a Page with six button blocks. Five became buttons in both apps; the one with 1,100 characters of
  arguments stayed text.
- Through the route: the exact call ran once with the Page's arguments; the same call with keys in another order
  and the app's name in capitals ran; a changed recipient, another tool of the same app, and the oversized block
  were refused; a button naming Linear answered "Linear isn't connected."; the test app's log held exactly the
  calls that were allowed.
- Mac: the dialog with the largest allowed call showed the app, the tool and all arguments, with Run below them;
  Run made the call and the answer showed above the Page; the Linear button showed "Linear isn't connected.";
  the routine button asked "Run routine … on Chief of Staff?".
- iPhone simulator: the sheet with the largest allowed call showed all of it with Run after the last line; Run
  made the call with exactly the Page's arguments (compared with the test app's log); with the Page rewritten on
  the Mac while the phone still showed the old one, Run was refused with the reason, and the button, opened again,
  showed the new recipient; the Linear button showed "Linear isn't connected."; the routine button still asks in
  its alert. The answer showed at the bottom and no button moved. A second button's sheet, opened right after a
  press, stayed open past the note's eight seconds. The sheet was also looked at in dark.
- Mac, the same again on the final build: a call the Page no longer held was refused and the Page reloaded (the
  dialog then showed the new recipient); the answer showed under the Page; a long label wraps.
- Security check: 123 checks pass, three of them new (refusals from the Mac and a phone, including an app not
  switched on for that Bot; one press is one call and leaves no standing permission; a shared Page shows no
  button and nothing of what it holds).

Not tested in round 11: a real model writing the block from an ordinary sentence, a real connected app (Linear,
Gmail), a press through the tunnel away from home, two presses at the same moment, and the Mac dialog in the
light theme. The security check ran before the last three interface fixes (where the answer shows, its timer, the
reload after a refusal) and one reworded refusal; none of them changes what the server allows.

Built (December 13, Grok Bot features, round 10):
- A Bot can set up a watch when you ask it in chat (`server/watch-tools.ts`, the `create_watch` tool), as in Grok
  Bot: "tell me when this page shows it back in stock", "watch my inbox for invoices". It is the same watch as in
  round 9, made through the same code as the routine form (`addWatch` in `server/watch.ts`), so the limits are
  the same: public pages only, every 15 minutes at the most, 5 pages; an app every 10 minutes at the most.
  - A card comes first, for every watch: there is no "always allow" for it. The card shows the whole address
    first (query included; at most 500 characters when asked for in chat), then the routine's name, when it runs,
    and what the Bot will be told each time. On the iPhone this card is shown whole, never cut after eight lines
    like other cards, so the address cannot be pushed out of sight by a long name.
  - Nothing is fetched before you allow the card. An address that plainly names this Mac is refused before any card.
  - A watch on a connected app calls that app afterwards with no card. So it needs a tool the Bot is already
    always allowed to use, and its card can be allowed on the Mac only: on the iPhone it shows Deny and "To allow
    this, answer on the Mac" (the server refuses a phone's "allow" too). This is a new kind of card, `macOnly`,
    for anything that sets up something that then runs unattended.
  - Only in the Bot's own chat, when you ask. In a run started by a routine, a watch, a webhook or another Bot,
    and in a group chat, the tool refuses in words: text on a watched page cannot ask for another watch.
  - `list_routines` now tells the Bot what a watch watches. `update_routine` can rename, reword, pause and
    resume one, and change how often it checks and the words it waits for ("check hourly instead"), with its usual
    card; never what is watched.
  - One tool was added, `update_routine` got two inputs, and the descriptions of `create_routine` and
    `update_routine` changed, so each Bot starts a new conversation at its next message (memory carries over).
Tested in round 10, on the test copy with the test model (it calls the tool when told `use create_watch {…}`), the
Mac interface and the iPhone 18 Pro simulator:
- A page watch asked for in chat: the card showed the name, when it runs, the whole address and the instruction;
  the test page got no request before the card was answered and one after; allowed, the watch was there with no
  runs. Denied: nothing saved. Allowed from the iPhone's card ("Allow once", "Deny", "This one asks every time"):
  the watch was created.
- Refused with the reason and no card: this Mac's address, localhost, 12 and 5 minutes, a file address, an app
  that is not connected, an app tool the Bot is not always allowed to use.
- An app watch: the Mac's card had "Allow once" and "Deny" and no "Always allow"; the iPhone's card had only
  "Deny" and the line about the Mac; allowed on the Mac, the watch was there.
- The same request in a run a routine started: refused in words, nothing set up.
- With an 80-character name, 200 characters of words to wait for and a 300-character address: the iPhone's card
  showed all of it, the address first and complete.
- A watch made through the routine form's route after the two paths were joined: saved, looked once, no runs.
- `list_routines` listed both watches with what they watch. `update_routine` set a watch to 45 minutes and the
  word "invoice" after its card; 12 minutes for a page was refused; on a clock routine it said that is not a watch.
- A watch that had paused itself was resumed by the Bot (`update_routine`, with a card): on again, the pause
  reason gone, the count started over.
- Two test Bots each got exactly one "tools were updated" divider, however many messages followed.
- The security check passed in full with two new cases (a phone cannot allow an app watch's card, only deny it;
  a watch card offers no standing permission, this Mac's address gets no card, an unasked run sets up nothing).
Not tested in round 10: a real model choosing the tool from an ordinary sentence and filling it in well, a real
connected app, the refusal's wording when asked in a group chat, and the Mac interface opened through the phone's
door hiding "Allow once" on a Mac-only card (the server refuses that allow either way; that is in the security check).

Built (December 13, Grok Bot features, round 9):
- A routine can watch a web page or a connected app and run when something new shows up there (`server/watch.ts`),
  Grok Bot's "Watch an app or web page". In a routine's "When to run", choose "When a web page or an app shows
  something new". The routine then runs only when a check finds new text, and the Bot is handed what is new
  (as outside data, like a webhook's payload, never as your instruction). In the chat such a run is marked "Watch".
  - The Mac does the checking itself, with no model, so a check costs nothing; only a run that follows a change
    counts toward the daily cap. It compares the lines of text it finds with the lines it found last time.
  - A web page is read plainly: not signed in, no cookies, and without running the page's scripts. So a page
    that needs a login, or that fills itself in after loading, cannot be watched. Only public addresses: this Mac
    and the home network are refused, also when a page redirects there. At most every 15 minutes, 5 pages in all.
  - A connected app is read by calling one thing in it with fixed details, at most every 10 minutes. Because that
    happens with no card, it works only for something the Bot is already "always allowed" to do in that app, it is
    checked again at every look, and it stops (with the reason shown on the routine) once that permission is
    removed. Set up on the Mac only; the phone can change how often it looks and the filter, not what is watched.
  - "Only when the new text mentions…" narrows it: "in stock", "invoice". Other new text is noted as seen and
    starts nothing.
  - Saving looks once. If that fails (wrong address, a picture, an error page) nothing is saved and the reason is
    shown; what is there at that moment counts as seen. A check that fails later is not a change and is shown on
    the routine ("The last check failed: …"). Nothing is checked while the routine is paused or the Bot is
    working, including while one of its cards waits for you.
  - Many pages show something different on every load (a counter, a greeting). When a check finds new lines on a
    page it looks a second time a few seconds later, and only lines that are there both times count.
  - A clock, a view counter or "5 minutes ago" changes at every check, and every check would start a paid run
    with nobody watching. So the Mac also remembers each line with its numbers blanked. A new line counts as
    restless when a line like it, apart from the numbers, was there last time and none like it is left as it was:
    the old line turned into the new one. When that is the only news a few checks running, the watch pauses
    itself, says why on the routine and leaves a line in the Bot's own chat. A list is not caught by this (order
    1043 arrives and orders 1041 and 1042 are still there), nor a price that changes now and then (the quiet
    checks in between undo it). Switching the routine back on, in either app or by the Bot, starts the count again.
  - Nothing is checked while the day's spending cap is reached, so a change found then is not lost; it is found
    at the first check after the cap lifts.
  - An app's tool that describes itself as changing things there cannot be watched (most apps say nothing about
    their tools; then it is your choice, and the form says to pick something that only reads).
  - A page is reduced to its text in one pass that never looks back, so a broken or hostile page (a million
    unclosed tags) costs a few milliseconds, not minutes of a frozen app.
  - "Test run" runs the routine now and tells the Bot what is there at the moment.
  - What it saw is kept as short fingerprints, not as text, so a restart or a release starts no runs.
  - Both apps: the Mac form makes and edits page and app watches; the iPhone form makes and edits page watches,
    and shows an app watch with its interval and filter.
  - No tool of the Bots changed, so no conversation was restarted by this release.
Tested in round 9, on the test copy with the test model, the Mac interface and the iPhone 18 Pro simulator, against
a page on this Mac that could be edited and that showed a different counter and id on every load (reached through
a test-only host name, `BOTCLAW_WATCH_TEST`, under which a watch's minutes pass as seconds):
- Refused, with the reason and nothing saved: this Mac's own address, localhost, a home-network address, a file
  address, an address with a password in it, a picture, an error page, a page with no text, a redirect loop, a
  redirect to this Mac, something that is not an address, and a check every 5 minutes.
- Unchanged for 40 seconds (several checks): no run, although the counter and id changed on every load. A line
  added: one run, and the Bot was handed that line alone. No cookie was sent back although the page set one.
- With "mentions in stock": a new line without those words started nothing; a new line with them (in other
  capitals) started one run with only that line.
- Paused: the page was not fetched at all. Resumed: it ran for what had changed meanwhile.
- The page taken down: "The last check failed" on the routine and no run; brought back unchanged: no run.
- The app restarted: no run.
- A real page over https was accepted; a site whose certificate is for another name was refused; the sixth page
  was refused ("Up to 5 web pages").
- A connected app (a stand-in mail app): refused until the Bot had "always allow" for the thing to check; then
  a new mail started one run with that mail's line; with the permission removed the next check failed with the
  reason and no run. Something the Bot is not always allowed to do (sending mail) could not be watched.
- The Mac form: created a page watch, listed only always-allowed things for the app, showed the last check.
  The iPhone: made a page watch from its form, listed the watches, opened one, changed its interval and saved;
  an app watch showed no address and the note that it is changed on the Mac; the chat marked the run "Watch".
- "Test run" on a watch ran the routine with what was on the page at that moment.
- Found in review and fixed before release: the first version reduced a page with patterns that took minutes on
  a page of 200,000 unclosed comment openers, which would have frozen every Bot (measured: no answer in 3 minutes;
  now 3 ms, and 0 to 45 ms for nine other hostile shapes of up to 2 MB).
- A page with a clock line that changed every 10 seconds: a few runs (two to five; this fast clock was often
  caught mid-tick by the second look, which a real page's minute clock rarely is), then the watch paused itself
  with the reason on the routine (Mac and iPhone) and a line in the chat. Switched back on with a filter that the clock
  line does not match: no more runs. A price changed four times with quiet checks between: four runs, not paused.
- A list that got one new order at each of five checks in a row, as a page and through the stand-in app: a run
  for each, and not paused (the first version of this guard would have paused it; found in review).
- Without the test switch, as the live app runs: the test host was refused ("No site was found at …"), 14
  minutes was refused, and a real public page set to 15 minutes was checked again 919 seconds after the first
  look, with no run and no error.
- With the day's cap reached and a new mail in the stand-in app: no check and no run for 30 seconds; with the cap
  lifted, one run with that mail.
- A tool of the stand-in app marked as changing things: refused as a watch, although the Bot was always allowed
  to use it. The Mac form: broken details (not JSON) keep Save switched off, with a line saying why.
- The tools' fingerprint is the same as in the round 8 release (`02a15e76cd185ac1`), so this release restarts no
  conversation.
- The security check passed in full with two new cases: no watch on this Mac or the home network or more often
  than 15 minutes; a phone cannot set up or retarget an app watch, only slow it down; what a watch saw is never
  sent to an app.
Not tested in round 9: a real connected app such as Gmail,
a real model acting on what was found, and the form in the real Mac app window (it was the same page in the
test browser).
Different from Grok Bot, or not built: in round 9 a watch was set up in the routine form only; asking the Bot in
chat came in round 10 (above). One routine watches one page or one thing in an app, not three. No "describe
what counts" judged by a model at each check: the words filter instead, and the Bot's own instruction decides
what to do with what is new.

Removed for now (December 12): voice chat, with all its local models, from the Mac interface and the iPhone app.
The owner asked for it: it was very slow and the models took about 7 GB of storage; it will be looked at again later.
Until then, every line below that describes voice chat, the Mac's natural voice (Kokoro), the Mac's speech models
(Whisper, the Hebrew models), the "Start Voice Chat" shortcut or the call's Live Activity describes something that
is no longer in the app. The last commit that has it is tagged `voice-chat-last` (`git show voice-chat-last`), so
it can be brought back from there. Do not rebuild it as a missing Grok Bot feature without being asked.
- Gone: the wave button in the message field (Mac and iPhone), the voice bar, the call that went on outside the
  app with its bar, Live Activity and Lock Screen buttons, the "Start Voice Chat" shortcut (an Action Button set to
  it must be pointed at something else, such as "Start Dictation"), the voice and speed choices, the `spoken` mark
  on a message, and on the Mac `server/speech.ts`, `server/speech-worker.ts`, `server/voice.ts`, `server/voice.py`,
  the `kokoro-js` package and the `data/models` folder.
- Stays: dictation with Apple's own speech recognition (the microphone in the message field and ⌘D on the Mac, the
  microphone on the iPhone, and the "Start Dictation" shortcut with its Live Activity), and voice memos from a Bot,
  now read by the device's own voice (the Mac's or the iPhone's) instead of a voice made on the Mac. "Voice chat"
  cards from earlier calls still show in a chat, with their transcript.
- Tested after the removal, on the test copy with the Mac interface and the iPhone simulator: the four removed
  routes answer 404; no chat got a "tools were updated" divider (no tool changed); the message field shows the
  microphone and Send and no wave button in both; a voice memo plays and stops in both; old "Voice chat" cards
  still show; in-chat dictation on the simulator asks for speech recognition with the new wording and starts the
  microphone, then stops at once without ever showing as listening, because the simulator has no speech model (the
  dictation code itself is unchanged, line for line); the Shortcuts app lists "Start Dictation" and "Send Message" and no "Start Voice Chat"; "Start
  Dictation" with a scripted line shows its Live Activity ("Ready to send") and Send delivers the message; both
  iPhone builds (with and without Apple Home and Health) compile; the full security check passes.
- Not tested: real speech into dictation, in the chat or from the shortcut (the shortcut's test used a scripted
  line), which needs a real iPhone; how the iPhone's own voice sounds reading a Hebrew memo; a memo played in the
  real Mac app (it was played in the test page in a browser).

Built (December 12, Grok Bot features, round 7):
- Apple Health (`server/phone-tools.ts` `phone_health`, `ios/BotClaw/HealthApp.swift`). Grok Bot added a Health
  connector on December 4; this is ours. A Bot can read, never change, the Health data you allow: steps, distance,
  active energy, exercise minutes, flights climbed, heart rate, resting heart rate, heart rate variability, sleep,
  workouts and weight. It comes back per day (totals for activity; average, lowest and highest for the heart; time
  asleep per night with its stages, counted once when a watch and a phone both recorded it; each workout with its
  kind, length, distance and energy), for the last 7 days unless the Bot names a range, at most 92 days a call.
  - It asks every time. There is no "always allow" for Health, on the Mac or the phone, and Auto Review never
    answers for you, because what comes back is about your body and goes to the Bot's model.
  - The reading is done by the iPhone (the Mac has no Health data); the card, the step ("Read Apple Health") and the
    answer show in both apps, and you can allow it from either. Like the other phone apps it works only from the
    Bot's own chat with KodeBots open on the phone.
  - iOS decides what KodeBots may see: Settings › This iPhone › Health › Allow opens the iPhone's own Health sheet,
    where you pick the kinds (and, on iOS 27, the last 30 days or everything). iOS never tells an app what you
    refused, so the row then reads "Asked", not "Allowed", and an empty answer says it may be "no data" or "not
    shared".
  - **It needs the same one thing from you as Apple Home**: Apple only puts Health into an app signed with an
    account that Xcode is signed in to. Until then `scripts/install-iphone.sh` builds the app without Home and
    Health, says so, and neither shows on the phone.
  - This adds a tool, so at the release every Bot starts a new conversation ("The app's tools were updated…");
    memory carries over.
Tested in round 7, on the test copy with the test model and the iPhone 18 Pro simulator (iOS 27.2), with sample
data typed into the simulator's Health app:
- Health shows under This iPhone with Allow; Allow opened the iPhone's own "Health Access" sheet (read access only,
  11 kinds); afterwards the row read "Asked".
- A Bot's request raised the card "Read your Apple Health data" with only "Allow once" and "Deny" on the Mac and on
  the phone (the phone adds "This one asks every time."); allowed once from the Mac and, another time, from the
  phone, the phone answered with "2026-12-12: 4321 steps" and "8 h 0 min asleep (core 8 h 0 min), from 04:18 to
  12:18", and said plainly which kinds came back empty. Each new request asked again.
- A range over 92 days is refused before you are asked.
- The security check passed in full (115 checks) with the new case (Health asks every time, has no standing rule, and an
  over-long range raises no card).
Not tested in round 7: Health on the real iPhone (left out of its copy until Xcode is signed in), heart rate,
workouts and two devices recording the same night (no such sample data), and a real model choosing the tool.
Not built, and why: Grok Bot on CarPlay (Apple grants the CarPlay permission per app, on request; it cannot be
switched on from here); an iPad layout (their app also runs on iPad; ours is an iPhone app, which an iPad shows in
iPhone size). Some news sites say Grok Bot can read and send Messages; their own documentation lists no such thing,
and iOS gives no app a way to read your messages, so it is not built.

Built (December 12, Grok Bot features, round 6):
- A voice chat goes on when you leave the chat or the app (iPhone). The call now belongs to the app, not to the chat's
  screen (`ios/BotClaw/CallCenter.swift`): open another chat and a "Voice chat" bar sits under the header with the
  Bot, the call's clock, Mute and a red Hang up; leave the app and a Live Activity shows it on the Lock Screen and in
  the Dynamic Island, drawn after Grok Bot's (the Bot at the left, the clock over the Bot's name in grey, a grey
  microphone button and a red ✕), with "Calling…" until the Bot answers. Its buttons mute and hang up without opening
  the app. Starting a voice chat while on the line with another Bot asks "End the current voice chat?" with "End and
  Chat". A phone call, FaceTime or another app taking the microphone ends the voice chat, like Hang up. The "Start
  Voice Chat" shortcut hangs up when run while on the line (the Action Button pressed again), and asks which Bot when
  none is chosen and there is no primary one. The app declares background audio for this (`UIBackgroundModes: audio`),
  and plays a silent loop for the length of the call: iOS keeps an app going outside the screen only while it really
  plays or records, and between turns (the Bot thinking, the microphone muted) a voice chat does neither. While on a
  voice chat the microphone in another chat's message field says it is taken, and a new call never starts muted.
  The Mac has none of this: its voice chat lives in the window, and a Mac has no Lock Screen activity or Action Button.
- Dictation from Siri, Spotlight, the Action Button or a shortcut listens by itself (iPhone; `SiriDictation.swift`):
  "Start Dictation" starts the microphone without opening the app, and a Live Activity shows "Listening", who it is
  for and the words heard so far, with Cancel and Send. Nothing is sent until Send; a long pause stops the listening
  and leaves it "Ready to send"; three minutes without an answer drops it unsent. If the Mac cannot be reached on
  Send, the words go to that chat's message field instead of being lost. Where listening cannot start (microphone or
  speech recognition not allowed yet, Live Activities off, a voice chat on), Siri asks the old way. iPhone only.
- Save Draft, on the Mac and the iPhone: a draft card has "Save Draft" beside Discard and Send. It keeps the draft,
  with your changes, as a Page of that Bot named "Draft: <subject>", sends nothing, and tells the Bot so ("it was NOT
  sent… wait until the user asks"). The chat then reads "Saved to Pages, not sent". Only a draft can be answered
  this way: any other approval card refuses it (the security check tries, from the Mac and from a phone). A phone may
  save a draft: it is less than sending.
- A connected app's tile, on the Mac and the iPhone: the app card and the draft card show the app's first letter on a
  colour of its own (the same tile Connect apps always used for its featured list; the same letter and colour in both
  apps, from `appTint` in `web/src/ui.tsx` and `AppTile` in `ios/BotClaw/Cards.swift`). It is not the app's real
  icon: connectors do not come with one, and the app does not fetch pictures from the internet for them.
- The Mac's live-update stream opens at once (one line sent on connect) instead of at the first event.
- For testing: `KodeBots -Diagnose YES -Measure <file>` runs a script in the Mac app's own web view and prints its
  answer, which is how speed is now measured there; on a DEBUG iPhone build the `dictateSay` setting stands in for
  the microphone, as `-voiceSay` does for voice chat.

Tested in round 6, on the test copy with the test model and the iPhone 18 Pro simulator (iOS 27.2):
- Voice chat: started in a chat with the real microphone path (the simulator asked for the microphone and listened);
  the bar under the header in the Bot list and in another Bot's chat, with a running clock; the Live Activity in the
  Dynamic Island (compact and expanded) and on the Lock Screen; Mute from the Dynamic Island (the button and the
  small clock changed); Hang up from the Lock Screen while locked, after which the call's card was in the chat;
  "End the current voice chat?" → "End and Chat"; the "Start Voice Chat" shortcut from the Shortcuts app, and run
  again from another app while on the line, which hung up and left the call's card.
- Outside the app, on the simulator: a muted call (so nothing was recording) was still running, with its clock, after
  a minute on the Home Screen, and iOS's own log listed the app as kept awake for playing audio. The simulator is
  more lenient than a phone about this (it kept an earlier build without the silent loop awake too), so the real
  test is a call of a few minutes with the iPhone locked.
- Dictation: "Start Dictation" from the Shortcuts app showed the Live Activity, then the words, then "Ready to
  send"; Send delivered the message to the Bot; on a second run Cancel sent nothing and kept nothing. The words were
  scripted (`dictateSay`): the simulator run did not use the microphone for this, so real listening in the
  background is unproven until it runs on the iPhone. The first try failed usefully: iOS refused to start the Live
  Activity from the background until the shortcut was also declared a Live Activity shortcut, and it fell back to
  Siri's question as designed.
- Save Draft: on the Mac page, a draft with an added sentence was saved; the test mail server received nothing, the
  Page "Draft: Q3 plan" held the edited text, the Pages count went up, and the Bot's step said it was not sent. On
  the simulator the same with a second draft.
- App tiles: Mailer (purple M) and Gmail (red G) looked the same on the Mac page and on the simulator.
- Speed, in the Mac app's own web view (a test build of the Mac app pointed at the test copy, window on screen):
  first paint 128 ms; the 6,010-message chat opened in 86 ms (median of five, slowest 114 ms), a normal chat in
  51 ms; a typed letter showed within one frame (17 ms, slowest 18); scrolling the long chat up kept every one of
  120 frames at 17 to 18 ms, none late; no long tasks. On the simulator the 6,010-message chat was open and still
  0.9 s after the tap, slide-in included (a simulator on this Mac, not the iPhone itself).
- Running "Start Dictation" a second time while it listens answered "Already listening." and changed nothing.
- The security check passed in full (114 checks) with the new case.
- Seen in the live app's own record (read, not changed): after round 5 went live, a message sent from the real
  iPhone was answered by a real model with every new tool on offer and no error from the provider. So the phone's
  copy runs and the provider accepts the tools; no real model has yet chosen to call one of them.
Not tested in round 6: the shortcut asking which Bot when there is no primary one (the test copy has one); the new parts on the real iPhone (see "Only on your iPhone" below); a real phone call cutting
into a voice chat; the Action Button itself; real speech into the dictation Live Activity, and whether Siri saying
"Listening." aloud is itself heard as the first word (if it is, it shows in the words before you send, and Cancel
drops it); a real model answering a "saved as a draft" step.
Only on your iPhone, so not done by the build: Apple Home needs Xcode signed in to the developer account once
(Xcode › Settings › Accounts), then `scripts/install-iphone.sh` again; the first real alarm is the first timer a
Bot sets on the phone; the Action Button is set in Settings › Action Button › Shortcut › Start Voice Chat.
Still different from Grok Bot: a link card appears only for a page the Bot's own browser opened, with the Bot's
own view of the page as its picture (kept on purpose: fetching any link a Bot writes would let a poisoned page make
the Bot send your data out inside the address; say so if you want cards for every link anyway); the app tile is a letter, not the app's real icon; their share sheet, their
dictation Live Activity, their Apple Home screens and their alarm countdown have still not been seen, so ours are
drawn from their documentation's words.

Built (December 12, Grok Bot features, round 5):
- Apple Home (iPhone only; `server/phone-tools.ts` `phone_home`, `ios/BotClaw/HomeApp.swift`): a Bot can read your
  Apple Home accessories and change them: lights (on, brightness, colour), fans, blinds, thermostats, locks, garage
  doors and the alarm. It works like the other phone apps: a card first, every time, from the Bot's own chat, with the
  iPhone app open. "Always allow" can be saved on the Mac for reading and for ordinary changes; unlocking or locking a
  door, a garage door and the alarm ask every single time and Auto Review never answers for you. The phone checks each
  change against what it was told: the accessory's id and its name must both match, the setting must be one the
  accessory has, and the value must be inside the accessory's own range.
  **It needs one thing from you**: Apple only puts Home into an app signed with an account that Xcode is signed in to,
  and Xcode on this Mac has none. Open Xcode > Settings > Accounts, sign in with the Apple ID of team L5774582ZK, and
  run `scripts/install-iphone.sh` again. Until then the script builds the app without Home, says so, and Home does not
  appear under Settings > This iPhone; a Bot that tries is told why.
- "Open in KodeBots" (iPhone): when the share sheet cannot reach the Mac it says nothing was lost and offers a black
  "Open in KodeBots" button. The app opens on that Bot's chat with your note in the message box and the files
  attached, unsent. What was shared waits in the Keychain group only the app and its share sheet can read, for at most
  an hour and up to 6 MB. The share sheet's "To:" row now opens the list of Bots with a search field.
- "Open With" (Mac, the same idea): KodeBots is offered in Finder's Open With for any file, and a file dropped on its
  Dock icon is taken too. The file is attached to the message you are writing in the chat on screen (the primary
  Bot's when none is open), never sent by itself; up to 10 files of 20 MB each.
- Timers and alarms are the phone's own kind on iOS 26 and later (`ios/BotClaw/Alarms.swift`, Apple's AlarmKit): they
  ring like the Clock app's, also in silent mode or a Focus, and a timer counts down on the Lock Screen and in the
  Dynamic Island with a Cancel button (`ios/Activity`). The phone asks once whether KodeBots may set alarms. If you
  say no, or the phone refuses, a timer is set the old way, as a KodeBots notification, and the Bot is told which
  kind it got. Listing and cancelling cover both kinds.
- A connected app's card in the chat (`connector_card`, `server/card-tools.ts`), on the Mac and the iPhone: the
  app's name, a blue tick and "Connected" when it is connected and this Bot may use it, and a black pill. On the Mac
  the pill opens Connect apps; on the iPhone "Manage" opens the Bot's page, where its apps are switched on and off
  (connecting a new app stays on the Mac). The card reads the app's state when you look at it, not when it was sent.
- Link previews (`server/seen.ts`), on the Mac and the iPhone: when a Bot's answer links to a page its own browser
  opened, a card sits under the answer with the picture the browser took, the page's title, its own line about
  itself, and the site. The apps still load nothing from a link: a card exists only for a page the Bot already
  opened, and is drawn from what the Mac kept then (the newest 120 pages per Bot, under `data/seen`).
- The draft card was redrawn after the real one (see DESIGN.md, eighth pass), on the Mac and the iPhone.
- An email address in a message is no longer tinted like an @mention.
- Speed, measured (`scripts/speed-check.ts`: a headless Chrome against the built interface on the test copy, with a
  6,000-item chat; run it again after any change to the chat):

  | | before | after |
  |---|---|---|
  | Slowest frame while scrolling up through the long chat | 83 to 100 ms | 17 ms |
  | Frames over 20 ms in that scroll (of 240) | 1 to 3 | 0 |
  | The message you are reading, when earlier ones arrive | redrawn (every message was) | stays, moves 0 to 1 point |
  | App's own work when earlier messages arrive | 80 to 107 ms | 33 ms |
  | The interface's script, as sent through the phone door | 606 kB | 181 kB |
  | A chat's newest 300 messages, as sent | 119 kB | 11 kB |
  | Opening the 6,000-item chat (click to messages on screen) | 67 ms | 67 ms |
  | Opening an ordinary chat | 38 ms | 38 ms |
  | One key in the message box (the app's own work) | 0.9 ms | 0.9 ms |

  The cause of the scroll catch: the list of messages was built as pairs (time stamp, message), which React matches
  by position, so adding earlier messages at the top drew every message again. It is one flat keyed list now, earlier
  messages arrive 100 at a time and are drawn in slices between frames. The server compresses the interface's files
  and any long answer for whoever asks for that, which is what a phone or another Mac away from home waits for.
  Left alone on purpose: the script is one 592 kB file; the parts that could load later are about 110 kB of it, worth
  a few milliseconds at start against a visible wait the first time Settings or a panel opens.
`phone_home` is a new tool, so every Bot starts a new conversation once more ("The app's tools were updated").
Apple Home, the share sheet and "Open in KodeBots" are iPhone only: HomeKit is not offered to an ordinary Mac app
(only to an iPad app run on a Mac), and the Mac has Open With instead of a share sheet.
Tested on the test copy: typechecks; the security check, with a new check that a lock, a garage door and the alarm
never carry "always allow" while a lamp does. On the iPhone simulator, in a build with Home: the Read card, iOS's own
"Allow KodeBots to access your Home data?", and the answer for a phone with no home set up; the Unlock card with no
"always allow" and the line "This one asks every time."; sharing a link from Safari and a 4.1 MB photo from Photos
with the Mac unreachable, then "Open in KodeBots": the app opened on the chosen Bot with the link in the box, and
with the photo attached, and sending it worked; picking another Bot from the list in "To:". The redrawn draft card
on the Mac (both themes) and on the simulator; an edited subject arrived as edited. "Open With" in the real Mac app
(a test build pointed at the test copy): a file opened with the app while it was starting, and another while it was
running, were both attached. The speed figures above.
The connected app's card and the link card were tried on the Mac page and on the simulator with the test model
("card Mailer", "card Gmail", "browse https://example.com"): the cards drew, Manage opened Connect apps on the Mac and
the Bot's page on the iPhone, and the link card showed the picture, the title and the site. No real model has called
`connector_card` yet.
Timers on the simulator: the simulator cannot show Apple's "allow alarms" question (its own log: the timer service
lacks the right to put up the alert), so it refused, and the timer was set as a notification and listed: the fallback
works. The real alarm, its countdown and its Cancel button have not run anywhere yet; the first timer a Bot sets on
the real iPhone is their first test.
Not tested: Apple Home with any real accessory (the simulator has none, and the phone's copy is built without Home
until Xcode has an account), so listing, changing, the range checks and the lock path beyond the card are unproven;
anything on the real iPhone beyond installing and starting the app; a real model; a Dock drop (the same code path as
Open With, not tried); speed on the iPhone (nothing in the iPhone app changed for speed this round, though it gets the
smaller answers too) and in the Mac app's own web view (the figures are from Chrome).
Still different from Grok Bot after round 5 (round 6, above, closed the first three): there was no Live Activity for
dictation or a voice chat; no "Save Draft" on a draft card; the connected app's card showed a plug sign; and a link
card appears only for a page the Bot's own browser opened (theirs appear for any link), with the Bot's own view of
the page as its picture.

Built (December 12, Grok Bot features, round 4):
- Draft cards, on the Mac and the iPhone: when a Bot is about to send an email or a message through a connected app,
  the card shows who it goes to, the subject and the text, and you can change the subject, recipients and text before
  it goes (`draftOf` in `server/connector-tools.ts`; it recognises tools named send, reply, forward or post, and leaves
  save-a-draft tools as plain cards). The buttons read Send, or "Send with my edits" once you changed something, and
  Discard. The Bot is told which fields you changed. The chat then says Sent, Sent with your edits or Discarded.
- A Bot can use the iPhone's own apps (`server/phone-tools.ts`, `ios/BotClaw/PhoneApps.swift`): Calendar (list, add,
  change, delete), Reminders (list, add, change, complete, delete), Contacts (search, list; read only), where the
  phone is, and timers and alarms. Every use asks on a card first, reads included, and only works from the Bot's own
  chat (not from a routine, a channel or a group chat). The Mac passes the request to a paired iPhone that has
  KodeBots open; with the app closed the Bot is told so after 25 seconds. Settings → This iPhone shows what the app
  may use and asks iOS for each. On the Mac, "Always allow this on your iPhone" saves a rule per app, for reading or
  for changing; the phone can never give one.
- Share to a Bot from any app on the iPhone (`ios/Share`): KodeBots is in the share sheet for links, text, pictures
  and files (up to 10 files of 20 MB each). You choose the Bot, add a note, and send; the app does not open. The
  share sheet reads the pairing from the Keychain, in a group only the app and its share sheet can read.
- A Live Activity on the iPhone (`ios/Activity`, `ios/BotClaw/LiveStatus.swift`): leave the app while a Bot you just
  wrote to is still working, and the Lock Screen and Dynamic Island show the Bot with Working, Needs your OK, Finished,
  Ran into a problem or Stopped. A tap opens that chat; coming back to the app ends it. While the app still hears the
  Mac (about half a minute after you leave) it updates itself. After that the Mac updates it through Apple
  (`server/push.ts`), sending one word and a time, never the Bot's name or anything said, and only if the Mac has a
  push key. With nothing heard for 20 minutes (45 seconds on a Mac without a push key) it reads "Open KodeBots to see
  where it is" instead of Working.
- Siri: "Start Dictation" no longer opens the app. Siri asks what to say, shows the words for you to send or cancel,
  and sends them to the Bot.
The phone-app tools are new tools, so every Bot starts a new conversation once more ("The app's tools were updated").
The share sheet, the Live Activity, Siri dictation and the phone-app tools exist on the iPhone only: they are parts
of iOS with nothing to match on a Mac. Draft cards are on both.
Tested on the test copy: typechecks and the security check (with new checks for the phone-request routes and for what
the Mac sends to Apple for a Live Activity, against a stand-in for Apple). Draft cards on the Mac in the browser pane
and on the iPhone simulator, against a stand-in mail connector: an edited subject and an edited text arrived as edited,
two-body drafts showed both, and Discard sent nothing. Phone-app tools on the simulator through a test Bot: every
Calendar and Reminders action, Contacts search and list, position, a timer that rang, the iOS permission prompts, the
clear error when a permission is off, a refusal from a routine, the 25-second answer with the app in the background,
and a request picked up when the app was opened. Sharing a link from Safari and a photo with a note from Photos (both
arrived in the Bot's chat; the photo as an attachment). The Live Activity on the simulator: it appeared in the Dynamic
Island with "Needs your OK" on leaving the app, turned to "Working" with a running clock after an approval given on
the Mac, opened the chat on a tap, ended on coming back, and ended as "Finished" on the Lock Screen. With a throwaway
push key on the test copy and a stand-in for Apple, the simulator handed its activity's address to the Mac and the Mac
sent "working" and then "end" for it on the Live Activity topic (this found and fixed a refusal: an activity's address
is four times as long as a phone's own). "Start Dictation" run from the Shortcuts app on the simulator: it asked for
the words, asked "Send … to Chief of Staff?", sent, and the app never opened. A signed build for a real iPhone with
both new parts.
Not tested: any of it with a real model, on a real iPhone or in the real Mac app; a draft card from a real mail or
Slack connector; Apple delivering a Live Activity update to a real phone (everything up to Apple was checked against the stand-in),
and its out-of-date wording; "Start Dictation" spoken to Siri (it was run from Shortcuts, typed); the share sheet with
a file, with several items, or on a phone that is away from home; phone-app tools refused in a group chat, a
repeating event, the alarm action, cancelling a timer, a named calendar or list; the new cards in the other theme.
Different from Grok Bot, on purpose or by limit:
- A send still goes without a draft card when you saved "always allow" for that tool or Auto Review allows it. That
  is how approvals already work here; routines that post by themselves depend on it.
- Reading the phone's calendar, contacts or position asks first too, like changing them.
- Timers and alarms were KodeBots notifications. (Real ones, and Apple Home, came in round 5.)
- The Live Activity followed a Bot's work, not dictation or a voice chat, which both stopped when you left the app.
  (Round 6 changed that: a voice chat goes on, and both have a Live Activity.)
- "Open in KodeBots" for a file from another app came in round 5.

Built (December 12, Grok Bot features, round 3), in the Mac interface and the iPhone app alike unless marked:
- A Library for each Bot (`server/library.ts`): the Pages, pictures, files and links it made, newest first, with
  filters (Pages, Media, Links, Files, Pinned) and pins. A pin made on one device shows on the other.
- Cards a Bot can put in its chat (`server/card-tools.ts`): a question with lettered choices (`ask_user`; you tap one or
  write your own answer), a suggested routine with Add and Dismiss (`suggest_routine`; nothing is created unless you
  choose Add), and a file from its workspace (`send_file`; a picture shows as a picture, anything else as a card that
  opens a preview). A Bot can also list and change its own routines and its notification setting from chat.
- Voice chat: when you hang up, a "Voice chat" card with the call's length and transcript stays in the chat. Voice,
  speed and language are chosen from the voice bar.
- Mark as unread for Bots and group chats. Group chats take attachments, and their members can be changed (two to six).
- One time zone for daily routines (Settings), with auto-detect from the Mac; a Bot's own zone still wins.
- Search also finds routines and files. On the iPhone, results can be narrowed (Messages, Bots, Group chats, Pages,
  Files, Routines).
- `kodebots://app/v1/prompt?text=…&id=…` puts a message in a Bot's box, unsent (the primary Bot when no id);
  `kodebots://app/v1/chat?id=…` opens a chat.
- Buttons on a Page: a Bot can put a button on a Page that runs one of its routines (a ```button block; ask it, such
  as "Add a button that runs the weekly digest"). Each press asks "Run routine … on …?" first. The server runs only a
  routine the Page holds a button for (`pages.button`), and says why when it cannot ("… has no routine with that name
  any more"). A Page shared by link shows no buttons.
- Comments on part of a Page (Mac, as in Grok Bot; Cmd+Shift+C): choose Comment, click a heading, table, chart or
  paragraph, or select a few words, and say what should change. Comments collect above the message box, can be changed
  or removed, and go with your next message, each naming the part it is about.
- Mac only: pictures open in a full-screen viewer with arrows, thumbnails, zoom, copy and save; find in chat (Cmd+F);
  the full shortcut set with a list (Cmd+/); rename a Bot by double-clicking it; print a Page or save it as PDF;
  spelling check on or off.
- iPhone only: a draft is kept for each chat and shown in the list; "Select text" on a message, with "Add to chat" for
  the part you picked; Siri and Shortcuts actions (send a message to a Bot, start a voice chat, start dictation, list
  Bots); haptics (Settings); a share button in the picture viewer.
- Speed: on the Mac a chat loads its newest 300 items and fetches earlier ones as you scroll, and typing or a streaming
  reply no longer redraws the conversation (on a 6,000-item test chat: opening 2.2 s to 0.16 s, 880 ms to 7 ms per
  key). On the iPhone a message's Markdown is parsed once and kept, so a streaming reply does not re-parse the
  messages on screen (the app stayed under 6% of one processor core in the simulator while a reply streamed into the
  6,000-item chat; there is no figure from before the change, and the reply was one short scripted sentence).
The new tools start a new conversation for every Bot once ("The app's tools were updated").
Tested on the test copy: each new server route and the security check; the new table and the Library on a copy of the
real database. On the Mac in the browser pane: Library with pins and filters, file preview, picture viewer with two
pictures, members dialog, search with file results, the time zone setting, a suggested routine added from its card
(the routine was created), the Library and the suggested-routine card in the light theme, a Page's button (it asked, then ran the routine; a button
for a routine that is gone said so; a routine the Page has no button for was refused), and comments on a paragraph
and a table sent with a message, and on a long table and a chart sent by themselves. On the iPhone simulator: every card with made-up and
real data, a question answered from its card, Library with pinning and the picture viewer, drafts, the prompt link,
Select text and Add to chat, search scopes, group members (saved, and seen on the Mac), the time zone page (saved),
the voice bar menu and a scripted voice chat ending in its card (seen on the Mac too), the cards in dark, and a Page's
buttons (the question, the run, and the reason shown when the routine is gone).
Not tested: any of it with a real model (the test Bots use a scripted stand-in); the Mac's voice bar and live
transcript (the test browser blocks the microphone); anything new inside the real Mac app or on a real iPhone; Siri
and Shortcuts actions run from Siri or the Action Button; haptics; the share button; on the iPhone, group
attachments, mark as unread, Add and Dismiss on a suggested routine, opening a file card, and dark for anything but
the chat cards; Page buttons and comments in the light theme, and Page buttons on the iPhone in dark; a `kodebots://` link in the
real Mac app; printing a Page; mark as unread on the Mac by hand (its route was tested); a shared link leaving a
Page's buttons out (the code path is the chart's); commenting on selected words; a real model writing a button block.
Not built, and why. X Chat and tagging a Bot on X: KodeBots has no X account behind it. Shopping, hotel booking and
payments: a Bot can browse, but KodeBots stores no payment card and never pays. Phone calls and meeting bots: they
need a phone and speech service plus an account for the bot. Microsoft Teams, Team Bots, shared workspaces, billing
and accounts: KodeBots is one person's app on their own Mac, with no accounts or server of ours. A cloud computer:
Bots work on this Mac. Image generation: no image model is connected. Video generation, for the same reason as images.
Built (November 28, Grok Bot features, round 2), in the Mac interface and the iPhone app alike:
- Routines started from outside (`server/hooks.ts`). Besides a schedule, a routine can now start when its webhook is
  called by a script (its key as a Bearer token, as before), by GitHub (the X-Hub-Signature-256 HMAC, keyed with the
  routine's key) or by Linear (the Linear-Signature HMAC, keyed with the signing secret Linear made, plus a
  webhookTimestamp no older than two minutes); when an email from someone other than you, whose sender the mail
  server verified, reaches the Bots' mailbox and matches its from and subject filters; or when a message in a Slack
  channel the app was invited to matches its channel and words. What arrives reaches the Bot only as outside data,
  never as your instruction, counts as unattended work under the daily cap, and starts a routine at most 30 times an
  hour. Webhooks are served through the tunnel too (`/hooks/<id>` on the away listener), so GitHub and Linear can reach
  them; a wrong key, a wrong signature and an unknown routine get the same answer. Your own email still goes to chat.
- A Page shared by link (`server/share.ts`): Share in a Page's view on the Mac, or its menu on the iPhone. Anyone with
  the link can read the Page, with later edits, until you stop sharing it; it works only through the tunnel
  (`/p/<token>`). The page is plain HTML made on the Mac with no script at all (the Markdown is escaped and charts are
  SVG), under a Content-Security-Policy that forbids scripts, outside loads and framing and sandboxes it, and it is
  never cached or indexed. Only you make or stop a link; no Bot has a tool for it.
Tested on the test copy: the security check, with new checks for each webhook kind (good, bad and stale signatures,
unknown routines, not taken at home) and for share links (readable by link alone, no script from text or charts,
headers, not served at home or for another host, made-up and stopped links); email and Slack filters choosing the
right routines; the Mac and iPhone routine editors; a shared Page drawn in Chrome; all database changes on a copy of
the real database (its two routines are scheduled ones, so no existing webhook becomes reachable through the tunnel).
After a review: an existing routine can switch between daily and every-N-minutes again; a Bot's template is shown on
screen and copied straight from the click (the Mac app's web view refuses a copy that waits for the network, and a
download link); a voice memo's player starts during the click and the Mac app lets page audio play, and pressing
Play was tried in the browser pane and on the iPhone simulator; a Page table's filter keeps its text while the Page
refreshes; reactions in group chats on both. Duplicate now keeps the time zone.
Not tested: a real GitHub, Linear, Slack or mail server sending to it (the Slack app also needs the channels:history
scope and message.channels event); a share link through the real tunnel; anything new inside the real Mac app (only
the browser pane and Chrome); a real model using the new tools (voice memo, chart, team overview, check-in); on the
iPhone, the time zone picker, template share and import, the Page share menu, and the new-routine trigger menu and
key card; on the Mac, the check-in switch, the time zone select, the Page Share panel and Cmd+D.

Built (November 28, Grok Bot features, round 1), in the Mac interface and the iPhone app alike:
- Replies and reactions: hover a message on the Mac (press and hold on the iPhone) to react with one of six emoji or to
  reply; a reply carries a short quote of the message it answers, which the Bot is shown too (`items.react`; `replyTo`
  on `bots.messages`). Cmd+D starts and stops dictation on the Mac.
- Voice memos: a Bot can send one with the `send_voice_memo` tool (up to 600 characters). It shows with a play button and
  is spoken in the Mac's natural voice through the existing `speech` route; nothing is stored.
- A time zone for each Bot's daily routines (Details → Routines). Daily times follow that zone's clock across clock changes.
- Ready-made teams in New Bot (Campaign team, Month-end close, Support queue): their Bots and a group chat in one go.
- Share a Bot as a template (Details → Share as a template; on the iPhone, the share sheet) and Import a template in New Bot.
  A template holds the name, job, look, scheduled routines and the skills they name, never memory, chats, logins,
  connectors, webhooks or files. An imported Bot starts with network and browser off, Auto Review on and its routines
  paused, and a skill never replaces one of the same name. Everything it brings is shown before it is created.
- The Primary Bot's daily check-in (Details, under Primary Bot): a routine the app keeps on whichever Bot is primary. It
  uses the new read-only `team_overview` tool and writes a short note on what got done and what waits for you.
- Charts in Pages and chats: a ```chart block with a small JSON spec draws a bar, line or pie chart (`web/src/chart.ts` on
  the Mac, Swift Charts on the iPhone). A table of more than six rows in a Page gets a filter box.
The new tools and tool descriptions start a new conversation for every Bot once ("The app's tools were updated").
Tested on the test copy: each server route, including what must be refused; the Mac interface in the browser pane; the
iPhone in the simulator (reply, reaction, voice memo, check-in switch, charts, filter, teams list); the same actions
through the door as another Mac; the database changes on a copy of the real database; security check. Not tested: a real
Bot (with a model) sending a voice memo, drawing a chart or running a check-in; playing a memo on the iPhone; Face ID
before creating a team or importing a template.

Built (November 28): the Mac app can show the KodeBots on another Mac (a MacBook showing the Bots on the Mac
at home). See "Showing another Mac's KodeBots" under Mac app. Tested on this Mac with a separate test copy of
the app (its own bundle id) and the development copy of KodeBots: pairing from the pasted text, the page, live
stream, a change and a message ("via" the Mac's name) through the pinned door, reopening from the saved pairing,
the "can't reach" screen with phone access off and recovery when it came back (on a re-check, as after waking
or changing network), the "removed" screen, a used code and a wrong certificate refused, a workspace picture
loading through the door, the built interface as `release.sh` serves it, no token left in the web view's files
after quitting, limited Settings and the window's own theme (in headless Chrome through the same door), security
check. Not tested: a second physical Mac, the macOS local network prompt (it does not appear when both are the
same Mac), away access through the tunnel, the re-check actually fired by waking, a network change or switching
back to the app (the test sent it a test-only signal), the pairing dialog and buttons clicked by hand (the test
used a launch option), and the release build installed in /Applications.

Built (November 27, third batch): a Today screen (Mac sidebar and iPhone home: cards waiting for your OK,
answerable there, routine runs of the last 24 hours with cost, each Bot's latest reply, Pages of the week,
today's spending; routes `today` and `search`, both allowed to a phone, read-only); a Bot's working steps folded
into one "N steps" line in chats and group chats on both (a pending card, a running or failed step, a step's
pictures and a written Page's "Open" link stay outside the fold); search inside chats and Pages (Cmd+K on the
Mac jumps to the message or opens the Page; on the iPhone a result opens its chat or Page but does not scroll
to the message, since the phone loads only the newest part of a chat); the Mac's message box no longer keeps
the tall height it could get when the chat opened in a narrow window, and the group chat's box now grows too.
Tested against a copy of the real database with routines off: folding, search and jump on the Mac (light and
dark), Today with a live card answered on the Mac and on the iPhone simulator, phone search and Page opening,
iPhone dark mode, security check. Not tested: the real iPhone, the old tall message box reproduced (seen once in
a screenshot; the fix makes an empty box always one line).

Built (November 27, second batch): costs in dollars (today, the last 7 days by day and by Bot, each routine
run) on the Mac and the iPhone; the daily cap in dollars with a notice at 80% and at the cap; prices for
non-Claude models set on the Mac (a phone is refused). Tested: the pricing of each kind of token, the Haiku 5.5
long-prompt price, free and unpriced models, both notices firing once at the right amounts and the cap stopping
unattended work, all in a throwaway data folder; the Usage pages on the Mac and the iPhone simulator against a
copy of the real database (the old usage priced to $2.51 for the week); the cap lowered from the phone; a
routine skipped over the cap with its cost recorded. Not tested: the notices with a real model call (seen only
in the test), a phone push for them, raising the cap from the phone (Face ID path unchanged), a non-Claude price
entered for real.

Built (November 27): tables, strikethrough and task lists in replies and Pages, on the Mac (GitHub-flavoured
Markdown) and on the iPhone (its own layout: columns up to 220 points wide, long cells wrap, wide tables scroll
sideways); Auto Review judging a routine's steps against that routine's instructions; nightly backups
(`server/backup.ts`, Settings, Backups). Tested: tables in chat and in a Page on the Mac in light and dark, on the
iPhone simulator in light and dark with short and sentence-long cells; the reviewer with the real Opus model on the
read-only command that stalled a routine on Nov 26 (allowed, citing the routine) and on `rm -rf` (sent to you);
backups made automatically and with "Back up now" on a test copy, a week's pruning, the database copy's integrity,
the push key and tunnel files compared byte for byte, and a workspace holding a pipe, a link to the home folder,
an unreadable file and a 101 MB file (each left out and listed, the rest backed up). Not tested: the old reviewer
asking again on that command (it allowed it in two replays, so the Nov 26 stall did not reproduce), a restore
done for real, the first nightly backup of the live app, "Show in Finder", tables in the iPhone's Pages screen.

Long conversations: past a set size (Settings → Usage, default 150,000 tokens) the Bot writes handover notes
and continues in a fresh conversation. The old conversation is never edited.

## Mac app

`mac/` holds a small native app: one window showing the KodeBots that runs on this Mac (`http://localhost:8787`),
with its own Dock icon. `scripts/install-mac-app.sh` builds it signed and puts it in `/Applications`. It keeps no
data: closing the window hides it (the Dock icon brings it back), and quitting it does not stop the Bots.

It adds what a bare web view lacks: confirm and prompt dialogs, the file picker, links that open in your browser
(web and mail links only), a title bar that follows the theme, a "KodeBots isn't running" screen that keeps
retrying, and the page's `Notification` backed by macOS notifications. Its page storage is separate from your
browser's, so one-time hints show once more. `KodeBots -Diagnose YES` prints what the web view offers the page.

Tested on macOS 27.2: the window on the real Bots, the dialogs (both answers), the file picker opening, a link
arriving in Safari, the title bar following a light and dark switch, the not-running screen, closing and
reopening the window, and zooming from the View menu. Not tested:
notifications (macOS asks the first time), voice input (the web view offers it, but the microphone was not
tried), actually choosing a file, and the copy buttons.

### Showing another Mac's KodeBots

The Mac app can show the KodeBots that runs on another Mac instead, for example a MacBook showing the Bots that
live on the Mac at home. It goes through that Mac's phone door (`server/mobile.ts`), the same encrypted, paired
connection as the iPhone, with the same limits: keys, the vault, connecting apps and channels, pairing phones,
backups, the Bots' browser window and importing memory stay on the Mac that runs KodeBots, and are left out of
the interface (the page is told by `limited` in its state). The theme and accent there are the window's own.

- On the Mac that runs KodeBots: Settings → Phone, switch phone access on, Pair a phone or Mac.
- On the other Mac: KodeBots menu → Connect to Another Mac…, then type the Mac address, port and pairing code
  and compare the check code it shows with the one on the first Mac (as on a phone), or paste the pairing text
  into any field instead. Both Macs must be on the same Wi-Fi for pairing. "Use This Mac's KodeBots" in the
  same menu goes back.
- The other Mac keeps the address and certificate fingerprint in its settings and its token in the Keychain. The
  web view gets the token as an HttpOnly, Secure, SameSite=Strict cookie that the app sets itself, so the page's
  scripts never see it; with a cookie, the door refuses any request that says it comes from another page.
- Away from home it uses the tunnel address, if the Mac at home has away access set up (`scripts/tunnel.sh`).
  After waking, joining another network or coming back to the front, it checks again which way works.
- It is listed under Paired phones and Macs on the Mac at home, and Remove there cuts it off at once.
- For testing: `-ServerURL <url>` points the app at another local copy, `-PairText '"{\"host\": …}"'` pairs at
  launch (quoted, because macOS reads launch values as property lists), `-PairCode "host port code" -CheckCode "ABCD
  EF01 2345 6789"` pairs the typed-in way, and `-Diagnose YES` prints a report.
  Build a test copy with its own bundle id (`PRODUCT_BUNDLE_IDENTIFIER=app.botclaw.mac.test`) so the installed
  app's pairing is not touched.

## iPhone app

`ios/` holds a SwiftUI app: pair with the Mac, see your Bots and group chats arranged as on the Mac (pinned
tiles, groups, sections, hidden Bots, search), chat with live updates and formatted replies, open a step to
see what it returned, load earlier messages, stop a Bot, and allow once or deny approval cards. A Bot's
details hold its look, label, switches, setup (job, model, browser, network), connected apps, routines,
Pages, memory, saved permissions and skills. You can create a Bot (with the Mac's suggestions) or a group
chat, add, edit, pause, test-run and delete routines, and read, edit and delete Pages. In a Bot's chat the "+"
attaches photos (from the library or the camera) and files. A sign-in form is answered on the phone, for that one sign-in. A Bot's Computer screen shows what
its browser shows and lets you look through the workspace. A Bot can be given a picture. Face ID is asked
before deleting a Bot or a group, before starting a new chat, before creating a Bot or copying one that has
Auto Review on (new Bots start with it on), before giving a Bot more reach, and before a login is sent. Its look
follows the reference screenshots in `design/reference/` (see DESIGN.md, and `phone-comparison.png` there
for the app beside the reference). The microphone in the message field dictates into the field; the black
button beside it sends. (Voice chat was removed for now on December 12; see Status.) `scripts/install-iphone.sh` builds it signed and installs it on
a connected, unlocked iPhone. Then on the Mac: Settings, Phone, switch phone access on, Pair a phone.

Photos leave the phone as JPEG, scaled down and without their location data, because the Mac does not read
an iPhone's own photo format as a picture; a picture chosen through Files in a format the Mac reads is sent
as it is. The workspace is also the home folder of the Bots' shell, so the phone's file view leaves out its
hidden files and `Library`, where command-line tools keep settings and sign-in tokens. Speech is turned into text on the phone where the phone can do
that itself. Attachments are for a Bot's own
chat, not for groups, as on the Mac.

(Removed for now on December 12, see Status; kept here for when it comes back.) Voice chat, on the phone and in the Mac app alike: while the Mac loads its speech models (`server/voice.ts`,
kept loaded for an hour after the last use) the bar says "Getting ready" and only then "Listening". The room's
noise is measured once per call from the quietest moments of the first 0.4 seconds, and what was said in that
time is kept, so speaking at once works. A turn sent by voice is marked `spoken`; the Bot is told its reply is
read aloud and to keep it to a few short sentences (`SPOKEN` in `server/agent.ts`). The reply is read sentence
by sentence while it is still being written. A failed request to the Mac for text or for a voice is tried
once more; only two failures in a row move the rest of the call to the device's own voice. Tested with the
test copy and the scripted line, in the Mac interface and the iPhone simulator (in both, the first sentence's
voice was asked for within a second of sending, with the turn still held at an approval card; in the simulator
"Getting ready" was seen turning into "Listening" with the models not yet loaded), and the listening rules
with recorded English and Hebrew replayed through them. Not tested: a real microphone, a real iPhone, a real
model answering a spoken turn, the Mac app itself, and the second try after a failed request.

Settings on the phone: its own appearance (system, light, dark), notifications, usage (today, the last seven
days by Bot in dollars, the daily spending cap and rollover size), what Bots are told about you, and your Auto Review rules.
Raising the daily cap, adding an "allow" rule and removing an "ask" rule ask for Face ID. The Mac's own look
cannot be changed from a phone. Taking control of the browser, teaching a task, saving a login, keys, the
vault, channels and pairing stay on the Mac.

Notifications reach the phone while the app is closed, through Apple's push service (`server/push.ts`,
`ios/BotClaw/Push.swift`). The Mac needs a push key for that: a `.p8` made in the Apple Developer account
with "Apple Push Notifications service" ticked, best limited to this app ("Topic Specific",
`app.botclaw.ios`) and to "Sandbox", the service that reaches an app installed straight from this Mac.
`scripts/push.sh setup ~/Downloads/AuthKey_XXXXXXXXXX.p8` moves it into `data/push/`, readable by you only;
no phone ever gets it. A phone hands the Mac its push address when its own Notifications switch is on and
takes it back when it is off or unpaired; removing the phone on the Mac removes the address. The Mac then
tells Apple when a Bot finishes, hits a problem or the daily cap, or is waiting for an OK or a sign-in:
for Bots whose own Notifications switch is on, and not for a run you stopped yourself. While you are at the
Mac with KodeBots in front and touched within the last minute, a notice is held back rather than sent (the
interface tells the server "still here" every 20 seconds): if you stay, or switch to another window, you
saw it and it is dropped; if the "still here" just stops, you walked off, and the phone is told about a
minute and a half late at most. What
goes through Apple is the Bot's name, a few fixed words ("Finished.") and which chat to open; never what
the Bot wrote, what it wants to do or which site it is on. Each notification also carries the red number
for the app's icon: how many chats have something unread or are waiting for you, the same ones the app
marks with a dot (hidden Bots are left out). When that changes without anything to announce, a chat read
on the Mac for instance, the Mac sends the new number alone, with no banner or sound; the app sets it
itself whenever it hears from the Mac. With the app in front no banner is shown, and a
tap on a notification opens that chat, also when the tap starts the app. Without a push key the phone
falls back to notifications of its own, which can only appear for the short while iOS keeps the app
running after you leave it. It works on the same Wi-Fi as
the Mac, and from anywhere once a tunnel is set up (see `server/mobile.ts` above): Settings, Your Mac on the
phone shows the tunnel address and whether it is connected at home or from away. The app looks again for the
best way when it comes to the front, when the phone changes network and when the live stream drops; a request
that changes something is sent a second way only if the first never reached the Mac.

Away access was tested in the simulator against a test copy and a temporary tunnel (home, then the direct
line cut: "Connected from away"; line restored and the app reopened: "Connected at home"), and the door with
curl through the real address: no token 401, pairing 403, a paired token 200, and the live stream. The owner
then confirmed it on the real iPhone on mobile data. Not tested: moving between Wi-Fi and mobile data with
the app open.

Tested in the simulator (iPhone 18 Pro, iOS 27.2) against a test copy: the welcome screen, pairing by typing
the details in and its error message, home in light and dark with a pinned tile, a group and a section,
search, a chat with every kind of row, sending, a real approval allowed once, stop, opening a step, the Bot
menu (pin, duplicate, rename), delete held back by a refused face and done with a recognised one, new chat,
loading earlier messages, a Bot's details (colour change, new routine, test run), a Page read and edited,
a routine and a Page deleted, a group chat created, read, written to, renamed and deleted, a Bot hidden and
shown again from the Hidden Bots row, a Bot created after Face ID, a copy and Auto Review each held back by
a refused face, a Bot deleted from its chat and from its details, two photos (one in the iPhone's own
format, which arrived as a JPEG) and a text file attached and sent, a Bot given a picture, a sign-in form
filled after Face ID with nothing saved to the vault, the Computer screen with the browser's picture and a
file opened from the workspace, and voice chat with a scripted line in place of the microphone: sent,
answered, read aloud, and held at an approval card until it was allowed on screen. Voice chat was also
started for real in the simulator (both permission prompts, listening, mute, unmute, hang up, start again)
without anything being said to it. The settings pages were opened, usage read, and an Auto Review rule
added from the phone and seen on the Mac side. Push was tried for real in the simulator, through Apple
with the real key: "Finished." and "Needs your OK to continue." arrived with the app closed and with it
quit, a tap opened the right chat both times, and nothing showed with the app in front. It was not
tried with a phone that is switched off for a while, or for a group chat's notice. The icon's number was
seen in the simulator going to 2 with two Bots finished and away again when both were read on the Mac side.
On the real iPhone the owner saw a test notification arrive and the number show on the icon. An image
saved by a Bot's step was seen in the chat on the Mac and the phone, opened large on the phone, and sent
photos were seen as pictures; an image downloaded from the internet by a real model was not tried (the test
Bot copied a file). A signed build for a real iPhone succeeds. Not tested: speech actually
recognised from a microphone, voice chat over Bluetooth audio, the camera, dictation from the keyboard,
photos kept only in iCloud, the phone's password filler on the sign-in form, QR scanning, move to section, make primary, webhook routines, the model and provider
pickers with real keys, connected-app switches (the test copy has none), large text sizes, VoiceOver, and
the local-network prompt. `-demoChat 1` adds one of every kind of row to an opened chat, `-pageSize 5` makes
paging easy to try, `-openBot <name> -openDetails 1` opens a Bot's details, and `-voiceSay "<text>"` makes
voice chat act as if that was heard.

## Running it for real

- `scripts/release.sh` copies the last git commit into `.release/`, installs its dependencies there, builds the
  interface, downloads the matching Bots' browser into `data/browsers` (about 380 MB, once per Playwright
  version) and restarts the app from that copy. A restart cuts off whatever a Bot is doing, so it stops, before the
  build and again before the restart, when one is working; `scripts/release.sh --now` goes ahead anyway. Your data stays in `data/`. Editing the source never changes
  the running app until you run this again.
- `scripts/tunnel.sh setup <address>` makes the Cloudflare tunnel for phones that are away and starts it at
  login; `on`, `off`, `status` and `remove` do what they say. `remove` leaves the DNS record for you to delete.
- `scripts/push.sh setup <AuthKey file>` puts your Apple push key in place so phones are notified while the
  app is closed; `status` and `remove` do what they say. `remove` leaves revoking the key at Apple to you.
- `scripts/login-item.sh on` makes that released copy start when you log in and restart if it stops;
  `scripts/login-item.sh off` undoes it. Logs go to `data/logs/`.
- Routines, channels and the nightly backup only work while the Mac is awake.

Built (December 24): the chat and the windows around it, compared with Grok Bot, ChatGPT and Meta's Muse (DESIGN.md,
seventeenth pass). The iPhone has Try again and Continue, Send now, Read aloud, the
starters and Copy on code; **its code up to `98381c4` has been built on the Mac, what came after has not, and none of it has been run yet**. Formulas are drawn on the Mac only.
- Continue after a stop, beside Try again after an error (both `POST /api/items/:id/retry`); Send now for a waiting message,
  which the Bot takes in between two steps (`POST /api/items/:id/now`). Both are open to a paired phone.
- Read aloud, the up arrow to edit your last message, starters in an empty chat, a button back to
  the newest message, drop a file anywhere, thumbnails of what is attached.
- Code with its language, colours and Copy; formulas (KaTeX, as MathML, loaded only when one is seen), also on a
  Page shared by link. Hebrew and Arabic lists, quotes and previews start on the right side.
- The app asks in its own windows, never the browser's; menus work from the keyboard; Escape closes one window at a
  time; the theme follows the Mac while the window is open; a lost connection is said.
- Today has two views. **Today** also says which Bots are working now and which routines come next. **Record** lists every
  step the Bots took, every approval with how you answered it, and every routine run (the last 500 of each), with
  filters and a search; a line opens its place in the chat. Meta's Muse keeps such a record, which is where the idea is
  from. On the iPhone, Today shows who is working and what
  comes next, and leads to the Record (`GET /api/record`; what a step printed is never in it).
- Connect apps: Notion, Todoist, Linear and monday.com connect with one press and a sign-in, as apps do in ChatGPT and Grok;
  before, every app needed a form filled in. When you come back from signing in it finishes by itself (before, it said
  "Not connected yet" until you pressed again), and you choose there which Bots may use it. "@" finds these apps too.
- **Files can be put back** (`server/kept.ts`). What a file held before a Bot wrote over it, or before a command changed or deleted
  it, is kept for 30 days: up to 20 versions of a file and 1 GB in all. When files that were there before are gone, the chat
  says so under the step, with one button that puts them all back; what a step changed is inside it. In the computer panel,
  "Changed and deleted files" lists everything, to read, put back or delete for good, and an open file has "Earlier versions".
  Putting back keeps what was there, so it can be undone. The copies share the files' space on the disk and are outside the
  workspace, where no Bot can read them. Not kept: hidden files, Library, node_modules, files over 100 MB, and files past the
  first 10,000. What a Bot did in an app or on a website is not a file and cannot be taken back this way. Mac only so far.
- **A Bot can be let into an app only to read** (`app_reads`, `refusal` in `server/connectors.ts`), set per Bot and app in Details,
  under Connected apps. The server looks at it before every call and before any approval card, so an earlier "Always allow",
  Auto Review, a Page's button and a watch are all held to it. What counts as reading is what the app itself declares
  (`readOnlyHint`); a tool that says nothing is left out, and the window says how many tools remain. This trusts the app's
  word: one that wrongly calls a tool read-only would get past. Switching the app off and on again does not lift it, and a
  phone can see it but not change it.
- **"Yes" or "no" typed at a waiting card answers it** (`web/src/yes-no.ts`), in English or Hebrew, as in Grok Bot; before, the
  message waited in line behind that same card. A line above the box says what Return will do. It presses the card's own
  button, so an edited draft goes out as edited, and never means "Always allow". Left as an ordinary message: anything longer,
  two cards waiting at once, or a card that came up after you began typing. A card out of sight is shown first. The same on the
  iPhone, except that a draft is sent with its own Send button, since the card holds what you changed in it.
- **Over Telegram, Slack and email** a waiting card can be refused with "no", never allowed: "yes" is answered with where to allow
  it, and any other message with the fact that it waits. Before, such a reply went in line behind the card without a word.
- **A Bot that waits for you in a group chat says so**, with a button to the card in its own chat; before, the group said it was
  "working". The sidebar reads "Needs your OK" for it and for its group.
- **A model key is checked when you save it**: the provider is asked, without running a model. A key it refuses is not saved, and
  the one before it stays; if the provider cannot be asked, the key is saved and the app says it was not checked. A provider you
  added yourself can be removed again, unless a Bot uses it.
- **When a model does not answer, the chat says why in plain words**: no credit, a refused or missing key, a model that is not
  there, a limit, no connection. It never shows the provider's raw answer; about a key it has a button to Models & keys.
- **Channels and connected apps say in plain words why they do not work**: a refused token or mail password, a wrong address, no
  connection, a missing Slack permission. A channel shows "Checking…" until the service has really taken its details, and a reply
  that could not be sent is told under Settings, Channels.
- **Stop everything**, on Today, in the search box, on the iPhone and through Siri ("Stop my Bots in KodeBots"): every Bot stops now, and no routine, watch, webhook, email
  or Slack trigger starts until you press Resume, also after a restart. What came due meanwhile is noted as skipped and waits for its
  next time; a one-time routine says in the chat that it did not run. You can still write to a Bot or run a routine by hand.
- **"Stop" means stop.** Written to a Bot at work (or a group, or from Telegram, Slack or email) it now stops it at once. Before,
  it waited in line behind the very work it was about. "Stop everything" does the above, "resume" from a channel undoes it, and
  a message that only begins with "stop" is still a message. Reviews tell of an agent that went on deleting mail while its
  owner wrote to it to stop. Telegram was tried against a stand-in; Slack and email share that code and were not.
- When an app's sign-in runs out, a new one is asked for. Before, a service that refused to renew the old one left the
  app stuck on an empty error until it was removed and added again. The chat of a Bot that uses the app now shows "Sign in
  to Notion" over the message box, then "Tell it to go on"; Today lists it, for a routine that met it overnight. The
  iPhone app says it in both places too, and that signing in is done on the Mac. A group chat shows it for the apps
  its Bots use, and tells those Bots to go on by name.
- **Allowed**, the third view beside Today and Record: everything your Bots may do without asking, Bot by Bot, with the day
  you chose "Always allow" and one press to take it back; also which Bots have Auto Review on. Before, it was only under
  each Bot's Details. Meta says you can review Muse's activity and manage its permissions at any time (ai.meta.com/muse,
  read as a search summary). The iPhone has it too, under Today; it can take a permission back, never add one (`GET /api/rules`).
- Drag a Bot in the sidebar to pin it, move it to a section, or hide it (Grok Bot 1.10 hides by dragging). The same
  choices stay in its menu. A very long email is read from its start only, so one mail cannot hold up the server.
- The daily check-in takes your own words on what to mention, what to skip and how to sound (Grok Bot 1.10 has this).
  You write them on the Mac, under the Primary Bot's Details; the iPhone keeps them when it changes the time.
- The first minutes: a Bot without a real model says so over its message box, with the one step that mends it (add a key,
  or switch to Claude once there is one); before, a first Bot made without a key played a scripted example and nothing
  said it was one. The Create dialog says it too. Return in the name makes the Bot, and the empty Today and Record say
  what they are for.
- When KodeBots stops answering for a moment (an update, a restart), a chat or Today opened meanwhile fills in by itself,
  a group stays open, and a message says so in plain words instead of the browser's "Failed to fetch".
- A dark KodeBots on a light Mac no longer flashes white at every start.
- "@" in a message also finds an app this Bot cannot use yet, as in Grok Bot: one that is added is switched on for the Bot
  after a question, one that is not opens Connect apps with its form filled in. Names that begin with what you typed come first.
- An app added while the Keychain is locked is no longer left behind half added, with its name taken.
- The iPhone has the field for what the daily check-in should mention or skip, too.
- Long names, unbroken words, long links and big tables stay inside the window at every size: a name is cut with "…" and
  the buttons beside it stay in reach. A Hebrew or Arabic list keeps its numbers on the right when its first item opens
  with an English word.
- What you change in one place shows in the others at once: a Bot made, renamed, pinned or hidden on the iPhone appears so
  in the Mac's window, and the other way round (before, only after the next message).
- Settings pages say what they are for in a line or two; the rest is under "How it works". Usage shows all seven days,
  and Ollama no longer looks as if it needs a key.
- For everyone who needs it: your messages sit on a shade of the Bot's colour dark enough for white words (4.5:1), and
  the parts of the window have names for a screen reader. An automatic audit (axe) went from 39 remarks to 2 small ones.
- Tested in Chromium on Linux with the stand-in model: each of the above by a script and by eye, in both themes and
  at 620 points wide. The behaviour check passed in full, with new cases for Try again, Continue and Send now, and for Allowed. The
  security check passed 97 cases; the other 12 did not pass on that machine, and the same 12 did not pass there
  before this work: most need macOS's sandbox, which Linux does not have. **Run it on the Mac before a release.**
- Connect apps was then checked the same way, start to finish against the stand-in service: one press, sign in, back, a Bot
  switched on and off, at 420 points wide too. A stand-in for the Mac's Keychain was used for it; with that, and
  with `BOTCLAW_IMAGES` set, the security check passed 99 cases. The other 10 all need macOS's sandbox (Bots' commands run
  in it) or a connection to example.com, which that machine lacks: they say nothing yet either way. The new windows were also run in WebKit on Linux, which is not the Mac app itself.
- Not tested: the Mac app window (WebKit), the sound of Read aloud, and Try again or Send now with a real model.
