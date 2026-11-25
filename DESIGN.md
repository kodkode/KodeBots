# KodeBots design reference

Taken from the app window shown on xAI's public Grok Bot page (x.ai/bot, viewed 2026-11-24) and its docs.
The real app was not seen. Match layout, structure and feel; keep KodeBots's own name, logo and avatar art
(their blob-with-eyes characters are xAI's artwork: use our own shapes).

## Look

- Dark neutral theme by default: window ~#1c1c1c, sidebar slightly darker (~#161616), raised surfaces ~#262626,
  hairline borders ~#2e2e2e, text ~#ececec, muted ~#8a8a8a. No coloured chrome; colour comes from Bot avatars.
  Light theme and "follow system" are settings.
- Rounded everything: bubbles ~16px, cards ~14px, buttons are full pills. Primary button = white pill with dark
  text; secondary = outlined pill; quiet = dark grey pill.
- Clean grotesque sans, ~14px body, medium weight for names.

## Layout

- **Sidebar (left, ~270px):** top row has two round icon buttons on the right: search and "+" (new Bot).
  Then pinned Bots as a grid of tiles (3 per row): large avatar with the name under it, selected tile gets a
  rounded-square highlight. Then the other Bots as rows: small avatar, name, one-line muted preview of the
  latest message. Named sections, "Hidden Bots" at the bottom. Primary Bot marked with a star. Account/settings
  row pinned to the bottom-left. "Connect apps" entry in the sidebar.
- **Chat (centre):** header with the Bot's avatar and name centred (click opens details); "Share" pill at right.
  Centred muted timestamp separators ("Friday 7:48 AM"). Bot messages are dark-grey bubbles on the left; the
  user's are light bubbles with dark text on the right. @mentions are tinted. Activity line while working:
  small round icon plus a muted word ("Exploring", "Thinking").
- **Cards in chat:** small muted label on top ("Needs your OK"), bold title, muted one-line detail, then pill
  buttons (primary first: "Send it" / "Review first"; "Send email" / "Discard").
- **Composer:** one rounded bar: round "+" button on the left (attach), placeholder "Message <Bot>", round
  light button on the right (voice when empty, send when there is text).
- **Computer panel:** title "Computer", one line saying what the Bot is doing, a "You're in control" amber pill
  when the user has taken over, then the live view.
- **Bot details:** opened from the name: name, picture, routines, share, notifications.
- **Settings dialog panes:** General (appearance: theme, accent "Bot color"/"Black"; Bot: timezone,
  auto-review + custom rules; Import memory), Computer, Vault, Usage, Updates.

## Behaviour notes from the docs

- Enter sends, Shift+Enter newline. Messages sent while the Bot works are queued.
- @ mentions: Bots, routines, apps; skills by name.
- Attention states in the sidebar: needs attention, unread, working.
- Shortcuts: Cmd+K palette, Cmd+N new Bot, Cmd+1..9 Bots, Cmd+, settings, Cmd+B compact sidebar.
- Approvals from unattended work expire after ~30 minutes.

## Second pass: screenshots of the real app (flaviocopes.com/grok-bot, viewed 2026-11-24)

Those screenshots span versions. The newest ones (round search and + buttons, centred title pill) match the
shell above, so the shell stays. Taken from them:

- **Avatars:** flat shape in the Bot's colour with two tilted white eye bars. Eight shapes (circle, blob,
  rounded square, pill, triangle, hexagon, cloud, drop) and ten colours (brown, red, orange, yellow, green,
  teal, blue, purple, pink, grey). Drawn from scratch in `web/src/ui.tsx`; not xAI's files.
- **New Bot screen:** large avatar, colour row, shape row, Name, "Get started", then "Suggestions" cards.
- **Sidebar rows:** name, optional small label chip, time on the right (clock time today, "Yesterday", then
  M/D), preview line; a green dot on the avatar while working; small grey section labels.
- **Routine panel:** back arrow and centred title; Active switch, Delete, black "Test run"; Name;
  Instruction; "When to run" box; "Run history".
- **Plugin browser:** title, search, category chips, two-column rows with icon, name, description, "Add".
- **Primary Bot dialog:** black round avatar with a star badge, title, one paragraph, two buttons.
- **Composer:** rounded box, grey "+" on the left, grey microphone and a solid round send button on the right.
- **In chat:** user bubbles solid (black in light theme), Bot bubbles grey, centred system notes and time
  stamps, file cards with an icon tile, the Bot's small avatar as the working indicator.

## Phone app reference (viewed 2026-11-25)

From the six screenshots on the real iPhone app's App Store page (apps.apple.com/app/id6794501026) and xAI's
mobile guide (docs.x.ai/grok-bot/mobile.md). Seen: the welcome screen and five chat screens, all in the light
theme. Not seen: the home screen (Bot list), search, a Bot's profile, routines, settings, the new Bot screen,
the computer view, and anything in the dark theme. Those are built from the guide's wording and the desktop look.

- **Welcome:** off-white page; Bot avatars floating at the edges, some cut off by the screen edge; the app name
  large and centred, one grey line under it; then two full-width pills: black with white text, and light grey.
- **Chat header:** a round white back button at the left, a round "…" button at the right, and between them a
  pill holding the Bot's small avatar and its name. No large navigation title.
- **Messages:** a small centred grey time stamp ("Today 8:00 AM"). Bot messages are light grey bubbles on the
  left, wide, with bold lead-ins and numbered lists. The user's are black bubbles with white text on the right.
  Corners about 18pt. Short confirmations ("Approved.", "Send it") are small black pills on the right.
- **Cards in chat:** white, hairline border, about 16pt corners. A connected app row (icon, name, tick,
  "Connected", black "Manage" pill). A choice list with lettered chips (A, B, C). Link cards side by side with a
  picture, title, two grey lines and the site. An email draft (app icon and name, bold subject, From and To rows,
  body, then quiet text buttons and a black "Send" pill). A file card (icon, name, size).
- **Composer:** a separate round "+" button at the left; a pill field "Ask <Bot>" with a microphone inside its
  right end.
- **From the guide:** the home screen has a "+" for New Bot or New Group Chat and a search over Messages, Bots,
  Group Chats, Files and Routines. Tapping the Bot's name opens its profile: notifications switch, routines
  (Active switch, schedule, next run, run history, swipe to delete, "Add routine"), Library (pages, images,
  files, links, grouped Today / This week / Older). A conversation can pin, hide, delete. Messages: text,
  dictation, voice chat, photo, file, @mentions in groups, touch and hold to select text. Drafts are kept per
  conversation. The computer view: watch, take over, "I'm done". Settings include notifications, usage and
  connected apps.
