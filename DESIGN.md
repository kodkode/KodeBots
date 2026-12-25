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

## Phone app design, third pass (2026-11-25): from the owner's screenshots

The owner supplied the references this time; they are kept in `design/reference/`. Seen on the phone: the
welcome screen, home (a promo render and a phone screenshot the owner supplied), a chat, Create New Bot, and Plugins. Seen on
the Mac: the Create New Bot dialog, the first-run New Bot page, and two dark-theme windows (sections, a group
list, a chat with a routine note). Where the promo render and the phone screenshot the owner supplied differ, the owner's
screenshot wins. `design/reference/phone-comparison.png` puts the reference beside the app, screen by screen.
Not seen on the phone, and so laid out by extension of the same language: the Bot profile, routines, Pages,
settings, search, the computer view, group chats, the voice bar and everything in the dark theme.

Rules the phone app now follows (`ios/BotClaw/Design`):

- **Page:** pure white (`#ffffff`); near-black in the dark theme (`#171717`). No outlines anywhere: groups of
  rows are soft grey fills (`#f4f4f4`, 20pt corners), fields are grey boxes, secondary buttons grey pills.
- **Floating controls:** round white buttons (44pt) on a faint shadow: back, search, "+", the message field
  and its "+". In the dark theme they are a step lighter than the page.
- **Home:** no title. A round mascot button at the top left (settings, with a dot for the Mac's connection),
  search and "+" at the right. Pinned Bots are large faces (86pt), three to a row, the name in grey beneath,
  an orange star badge on the primary Bot. Rows: a 46pt face, name 20pt medium, time in light grey on the
  same line, the last message in grey beneath, a blue dot for unread, a green dot on the face while working.
  Section labels are small sentence-case grey text.
- **Chat:** the back button, then a pill with the Bot's face and name (opens its profile; touch and hold for
  the Bot menu), and the computer button at the right. No "…" button. Bubbles have 22pt corners: the Bot's
  light grey, yours black (a lighter grey in the dark theme). The message field is a floating white pill
  with a separate round "+" before it; inside its right end a grey microphone (dictation into the field)
  and a black button that is voice chat when the field is empty, Send when there is something to send, Stop
  while the Bot works.
- **Sheets:** grey page (`#f1f1f1`), 36pt top corners, a round white close button with the title beside it,
  and one full-width black pill at the bottom. Create New Bot: a 148pt face, the name in a centred grey
  pill, the eight shapes in two rows of four with a ring round the chosen one, eleven colours in rows of six
  and five (black first), then "More options" for job, model, access and the Mac's suggestions.
- **Bot profile (ours, not seen):** the face (tap to edit the look in the same sheet as Create), the name,
  five round quick actions (New chat, Computer, Pin, Look, More), then grey groups: switches, Routines,
  Pages, Setup, Connected apps, Memory, Always allowed, Skills, Delete.
- **Kept from KodeBots, on purpose:** its own name, icon and hand-drawn shapes; pairing with a Mac instead of
  "Log in"; nothing that adds a connector from the phone. A black Bot is drawn white on the dark page.
- **For the Mac pass:** black joins the colour picker there too; the reference's eyes sit higher and to the
  right and move (they are animated), which neither app does yet; the Mac's dark theme, section labels and
  floating message field follow the two dark screenshots.

## Mac design, third pass (2026-11-25): from the owner's Mac screenshots

Seen (in `design/reference/`): the Create New Bot dialog in the light theme, the older first-run New Bot
page, and two dark windows (a sidebar with sections and group chats beside a chat and the computer panel; a
plain Bot list beside a chat). Not seen: settings, the plugin browser, routines, Pages, or any of those in
the dark theme, which keep their earlier look in the new colours.

- **Dark theme:** the conversation is the darkest surface (`#141414`), the sidebar a step lighter
  (`#1d1d1d`). Bot bubbles `#262626`; your own are a lighter grey (`#3c3c3c`) with white text, not white.
- **Light theme:** white conversation, `#f5f5f5` sidebar, light grey Bot bubbles, black bubbles for you.
- **Sidebar:** no product name. A search field ("Search", opens the palette), then "+". The selected row
  and tile are a soft lighter block.
- **Chat bar:** the Bot's face and name at the left, tools at the right (New chat, Pages, the computer).
- **Create New Bot:** a dialog titled so: a large face, "Name your Bot" in a centred field, the eight shapes
  in two rows of four with a thin ring round the chosen one, eleven colours in rows of six and five with
  black first, then "More options" (job, model, access, suggestions), Cancel and Create at the bottom right.
- **A black Bot** is drawn white with dark eyes on the dark theme, as on the phone.
- **Left as it was:** the accent setting still tints the message field's voice button with the Bot's colour
  when set to "Bot"; the reference's is plain. The reference has thirteen shapes; KodeBots keeps its own eight.

## Fourth pass (2026-11-25): the faces, and the home screen measured

The owner's verdict on the third pass was "improved but far from what I showed". The cause: the layout had
been matched but the most recognisable parts had not. Fixed in this pass, on both the phone and the Mac:

- **Bot faces:** redrawn after the reference. Soft, slightly turned shapes instead of geometric ones, and two
  small pills for eyes that lean back and sit up and to the right of centre, the right one higher. Thirteen
  shapes, as in the reference's Mac picker (the first eight keep their names, so existing Bots keep theirs;
  the new five are sparkle, clover, bloom, splat and pentagon). They are generated by `design/shapes.py`,
  which writes the same outlines for `web/src/ui.tsx` and `ios/BotClaw/Design/Avatar.swift`;
  `design/reference/shapes-preview.png` shows the set. A working Bot's eyes look around.
- **Home, measured on the phone screenshot the owner supplied (393pt wide):** no section labels for groups and Bots (one
  plain list; sections you named keep theirs); 48pt faces 22pt from the edge; name 20pt medium; time 16pt in
  light grey, with the weekday for the last week ("Tuesday"); the last message 17pt grey; about 88pt from
  row to row; a sage-green working dot; pinned faces 96pt.
- **The corner button** is your own picture in a white ring (chosen in Settings, kept on the phone), or a
  plain grey person. The robot mascot is gone from the home screen.
- **The shape picker** shows all thirteen with their eyes in rows of five, five and three.
- **Still different from the reference:** it has no "voice chat" button in the phone's message field (ours
  keeps one beside the microphone, as the reference's Mac window does); its promo pictures use brighter
  colours than the phone screenshot the owner supplied, which ours follow; the reference's eyes move more.

## Fifth pass (2026-11-25): legibility, colour, life, pictures

Asked for by the owner: polish both themes so text is clearly readable (the Mac most of all), better Bot
colours, Bots that feel alive, and images shown in the chat.

- **Text contrast, measured.** `design/contrast.py` prints the WCAG ratio of every text grey on every surface
  it sits on. Before this pass 34 of those pairs were under 4.5:1 (the faintest grey was 1.6 to 2.8:1, and it
  carried times, section names and step details). After it 3 are, all placeholder-on-field cases. Secondary
  text is now `#b4b4b4` (Mac dark), `#595959` (Mac light), `#b0b0b0` / `#5c5c5c` (phone); the quietest text
  `#969696` / `#6b6b6b` and `#989898` / `#6e6e6e`. A separate lighter grey (`Theme.trim`) is for things that
  are not text: rings, chevrons.
- **Text size on the Mac:** 15px body (was 14), 13.5px for previews and hints (was 12.5), nothing under
  12px, and the system's own font smoothing instead of the thin "antialiased" one. The phone's two smallest
  sizes moved up one step each.
- **A light Mac no longer opens with a dark flash:** the page follows the system appearance until it has
  read the theme setting.
- **Bot colours** are the reference's own, sampled from its picker in `design/reference/phone-five-screens.webp`:
  black, `#94633d`, `#ff2a3f`, `#ff6a00`, `#ff9800`, `#00c96f`, `#04bba8`, `#1285ff`, `#9359ff`, `#ff309d`,
  `#777777`. Existing Bots wearing an old palette colour move to the same place in the new one (`server/db.ts`).
- **Alive:** every face breathes with a soft squash and stretch, blinks, and glances about, each in its own
  time so a list never moves in step. A working Bot bobs and looks around busily. The small shapes in a picker
  hold still, and nothing moves under Reduce Motion.
- **Pictures:** an image a Bot's step saves or downloads into the workspace, or that its reply names, is shown
  in the chat on the Mac and the phone, and opens large on a click or tap; photos you send show as pictures
  too. The server decides which (`server/pictures.ts`, stored as `pics` on the chat item) and serves only real
  raster images from the workspace. Nothing a message links to on the internet is ever loaded.

## Sixth pass (2026-12-12): Library, cards, viewer

Built from the wording of xAI's Grok Bot docs (files and results, chat and collaboration, mobile, deep links), not
from screenshots: the docs pages read for this pass had no pictures of the Library, the question card, the suggested
routine card or the voice chat card. So their layout is ours, drawn with the parts already measured in the earlier
passes: the card shape, radius and border of the approval card; pill buttons (the filled one for the main action);
filter chips like the search scopes; list rows like the Pages list, with a 36-point thumbnail or file symbol.
- Question card: the question in semibold, each choice a full-width row with a letter in a small circle, and
  "Or write your own answer below." underneath. Once answered it shrinks to the question and "Answered · <choice>".
- Suggested routine: a small "Suggested routine" label, the name, the schedule in muted text, what it would do in an
  inset block, then Add routine (filled) and Dismiss.
- File card: symbol, name, "KIND · size", chevron. Pictures are never cards; they show as pictures.
- Voice chat card: phone symbol, "Voice chat", the length, and Show transcript.
- Library: chips (All, Pages, Media, Links, Files, Pinned), then Pinned, Today, This week, Older.
- Picture viewer (Mac): always dark, name and "1 of N" top left, actions top right, arrows at the sides, thumbnails
  along the bottom.
- Page button: the filled pill with a small play mark, on its own line where the Bot put it.
- Commenting on a Page (Mac): the Comment button turns into "Done commenting"; parts of the Page get a dashed outline
  in the mention colour under the pointer; a strip above the Page names the part picked and takes the comment;
  waiting comments sit above the message box in the same strip as "Replying to".
If the owner has screenshots of these screens in the real app, they outrank everything in this pass.

## Seventh pass (2026-12-12): draft card, This iPhone, share sheet, Live Activity

None of these four was seen in the real app: xAI's docs describe them in words only. Their layout is ours.
- Draft card: the approval card's shape with the label "Draft · needs your OK". Fixed lines (To, Channel) as muted
  label and value; Subject and the text as fields you can type in, the text field growing with its content; with two
  texts (plain and HTML) each has its label. Send is the filled pill and turns into "Send with my edits"; Discard is
  the quiet pill.
- This iPhone (Settings): one row per app (Calendar, Reminders, Contacts, Location, Timers and alarms) with its symbol
  and, at the right, Allowed, an Allow button, or Open Settings when iOS will not ask again.
- Share sheet: Cancel, "KodeBots", Send across the top as in Apple's own sheets; "To:" with the Bot's name as a menu
  (primary Bot first); what is shared as rows with a thumbnail or a symbol, the name and size; "Add a note" below.
- Live Activity: the Bot's dot in its colour with the phase's sign on it (a Bot that is black is drawn white so it
  shows on the island), the Bot's name, the phase in muted text, and a running clock while it works; the same row on
  the Lock Screen and in the opened island. Compact: the dot left, the sign right, orange when it needs you.

## Eighth pass (2026-12-12): the App Store screenshots, and what follows them now

Seen this time, in the built-in browser: the six screenshots on Grok Bot's App Store page
(apps.apple.com/app/id6794501026), and xAI's docs pages for mobile, chat and collaboration, and approvals. This
corrects the seventh pass: the draft card was not seen then; it has been seen now.
- Screenshot 5, an email draft: a white card; a small app icon and the app's name ("Mail") at the top left; the
  subject in bold; "From" and "To" rows with grey labels and hairlines between them; the text plain, with no field
  border; at the bottom "Manage Rules" at the left, and at the right "Save Draft" as plain text and "Send" as a black
  pill. The docs add the words "Needs approval", a menu entry "Disable drafts for Bot", and Send / Discard.
- Screenshot 3: a connector card (icon, name with a blue tick, "Connected", a black "Manage" pill) and a question card
  with choices lettered A, B, C. Screenshot 4: link previews as a row of cards (picture, bold title, two lines of
  text, the site's icon and name) and an "Approved." bubble. Screenshot 6: a file card (document icon, name, size).
  Screenshots 1 and 2: the welcome screen and a chat.

What follows it now, on the Mac and the iPhone alike:
- Draft card: the app's glyph and name at the top left, "Needs approval" at the top right in muted text; the subject
  in bold as a field with no border; To and Channel as rows with grey labels and hairlines; the text with no border,
  growing with its content; at the bottom "Discard" as plain text and "Send" (or "Send with my edits") as the black
  pill. On the Mac "Stop drafting" sits at the bottom left where theirs has "Manage Rules". We have no "Save Draft":
  a Bot's connector either sends or it does not, and Discard is the way out. The glyph is a blue envelope or speech
  bubble, not the connected app's own icon.
- The question card (lettered choices) and the file card (icon, name, size) already had the shape the screenshots show.

Still not seen in the real app, so still ours: the share sheet, the Live Activity, the This iPhone and Apple Home
screens, the timer's countdown (an orange timer sign, the label, the time left and a Cancel capsule; the ringing
screen is iOS's own), and "Open in Grok Bot". The share sheet follows the docs' words more closely now: the primary Bot starts in
"To:", a tap opens the list of Bots with a search field, "Add a note" below, and when sending fails a black
"Open in KodeBots" button finishes it in the app.
Built from what was seen, later the same day, on the Mac and the iPhone:
- The connected app's card: a sign in a rounded square at the left, the app's name in semibold with a blue tick, a
  muted line under it ("Connected"), and a black pill at the right ("Manage"; "Connect" on the Mac when no such app
  is connected). Ours shows a plug sign where theirs shows the app's own icon.
- Link previews: a row of cards under the answer, each with a picture on top, a bold title, up to two muted lines,
  and the site's name with a small sign. Ours exist only for pages the Bot's own browser opened, and the picture is
  the browser's own view of the page (the app still never loads anything a message links to; see the fifth pass).

## Ninth pass (2026-12-12): the voice chat's Live Activity, the Plugins screen, and Save Draft

Seen this time, in the built-in browser:
- A picture of Grok Bot's voice-chat Live Activity in the expanded Dynamic Island (in a news article about its
  Action Button): the Bot's avatar at the left; the call's clock in muted grey over the Bot's name in grey; at the
  right a dark grey circle with a white microphone and a red circle with a white ✕. The article's words: "Calling…"
  first, then the clock, and a small clock at the top of the screen once you leave.
- The Play Store's screenshots: the Plugins screen (a search field; rows with the app's real icon in a white
  rounded square with a hairline border, its name, two lines of description, and a green "Added" or grey "Add"
  pill), and a chat with a compact link card (small icon, bold title, the site's name).
- xAI's docs again for the words: the voice chat control "stays under the header", "End the current voice chat?" /
  "End and Chat", a Live Activity for dictation "with buttons to cancel or send", pressing the Action Button again
  hangs up. The docs do not describe "Save Draft"; it was seen only as a label on the draft card.

What follows it now:
- The voice chat's Live Activity (iPhone): the same row as theirs: the Bot's dot with a waveform, the clock over the
  Bot's name, a grey microphone circle (lighter with a struck-out microphone when muted) and a red ✕ circle;
  "Calling…" before the Bot answers; in the compact island the Bot's dot and the clock (orange when muted).
- The "Voice chat" bar under the header on other screens: the Bot's face, "Voice chat", the Bot's name and the
  clock, and the same two round buttons.
- Save Draft (Mac and iPhone): plain text between Discard and the black Send pill, where their screenshot has it.
  What it does is ours (their docs are silent): the draft becomes a Page and nothing is sent.
- The app tile (Mac and iPhone): a rounded square with the app's first letter, in one colour per app. Theirs is the
  app's real icon on white; ours is a letter because a connector brings no icon and the app fetches none.

Still not seen in the real app, so still ours: the dictation Live Activity (ours: a title, "To <Bot>", the words
heard, a grey ✕ circle and a blue ↑ circle), the share sheet, the This iPhone and Apple Home screens, the alarm's
countdown, the Live Activity while a Bot works, and the Lock Screen form of the voice chat's activity (ours repeats
the Dynamic Island's row).

## Tenth pass (2026-12-12): Apple Health

Read this time (words only, no pictures of the screens): a news article of December 4 on Grok Bot's Apple Health
connector, and the App Store description. Health sits "under the iPhone tab in the app's Connect apps menu"; its
line there says the Bot asks in the chat when a question needs it; the detail says it reads the Health data you
allow, like heart rate, activity and sleep, sends it to the model to answer you, and never changes it. The store
text names steps, sleep and workouts.

What follows it now:
- Health is one more row under Settings › This iPhone, after Home, with a heart outline and the same sentence
  shape as theirs: reads what you allow, when you ask, goes to the Bot's model, never changes your data.
- The card is the standard one ("Read your Apple Health data", the kinds, the range), with "Allow once" and "Deny"
  only. Ours asks every time; their article does not say whether theirs can be allowed for good.
- The row reads "Asked" after the iPhone's sheet, not "Allowed": iOS does not say what was granted, and the row
  should not claim it.

Still not seen in the real app, so still ours: everything in this pass (no screenshot of their Health row, card or
answer was found), plus the list at the end of the ninth pass.

## Eleventh pass (2026-12-12): voice chat taken out for now

The owner asked for voice chat and its local models to be removed for the time being (too slow, too much storage),
keeping Apple's own dictation. So, on the Mac and the iPhone, the message field's right end is now the grey
microphone (dictation) and the black button that is Send or Stop; the black button is no longer a wave when the field
is empty, and shows greyed-out Send on the Mac and nothing on the iPhone, as before voice chat existed. This is a
known difference from Grok Bot, whose field has a voice button, and it is on purpose. The voice bar, the "Voice
chat" bar under the header and the call's Live Activity described in the passes above are gone with it; the "Voice
chat" card stays for calls already in a chat. Nothing new was drawn, so no reference was looked at for this pass.

## Twelfth pass (2026-12-12): pictures a Bot creates

Seen for this pass: only the text of xAI's "Files and results" page (docs.grok.com/grok-bot/files-and-results.md,
"Create images and videos"), no screenshot of a created picture in Grok Bot's chat. From it: a picture is sent to
the conversation and found again in the Library; five shapes (1:1, 4:3, 3:4, 16:9, 9:16); on the desktop a click
opens it full screen with download and copy, on the phone a tap opens it with Share and Save.
So nothing new was drawn. A created picture is shown the way any picture a Bot saves is already shown (the rounded
picture under the step line, the viewer from the sixth pass), the step reads "Created a picture", and the approval
card is the ordinary one. Ours differs from theirs in one visible way: a card asks before each picture, because
here the picture is paid for from your own OpenRouter account. The Settings row ("Pictures", under Models & keys)
follows the provider rows above it.

## Thirteenth pass (2026-12-13): a routine that watches a page or an app

Seen for this pass: only the text of xAI's "Routine triggers" page (docs.grok.com/grok-bot/routine-triggers.md,
"Watch an app or web page" and "Limits"), no screenshot of the routine screen with a watch on it. From the text:
the routine's "When to run" says the trigger in words; a check every 10 minutes, a web page no more often than
every 15, five watched pages in all; what is there when it is set up counts as seen.
So the existing routine form was extended, not redrawn. "When to run" gains one more choice next to the webhook,
email and Slack ones, with the same compact fields under it (what to watch, how often, the address or the app,
"Only when the new text mentions") and the same small grey explanation. A saved watch reads in words at the top
of that box ("New on example.com/prices, checked every 15 minutes"), as the other triggers do. In the chat a run
it started carries the small tag the webhook runs have, reading "Watch · name".
A watch that pauses itself (a number there changes at every check) reads "paused" in the routines list like any
routine switched off, shows the reason in the warning colour where the last check is shown, and leaves one grey
line in the Bot's chat, so it is not found out days later.

Fourteenth pass (2026-12-13): a watch asked for in chat

Seen for this pass: the same text of xAI's "Routine triggers" page as for the thirteenth pass (you ask the Bot and
it sets the watch up); no screenshot of that conversation. So nothing new was drawn: the request is an ordinary
approval card, titled "Watch a web page" or "Watch <app>", with the address first, then the name, when it runs
and the instruction in the card's grey box; on the phone this card is never cut after eight lines. The step in the
chat reads "Set up a watch". One thing is new in the card: when only the Mac may allow it (a watch on a connected
app), the iPhone's card has no "Allow once", only "Deny", and its small grey line reads "To allow this, answer on
the Mac", in the place where "To always allow this, answer on the Mac" stands on other cards.

Fifteenth pass (2026-12-13): a Page button that calls a connected app

Seen for this pass: the text of xAI's "Pages" and "Make and share a page" pages (a button "can run one of the
Bot's routines or make one call in a connected app, such as creating a Linear issue"; each press asks you to
confirm, with Run and Cancel; a failed button says why, such as "Linear isn't connected."). No screenshot of the
button or of its question was seen, so the look is ours: the same pill button with a play mark as a routine
button, and a question in the app's own dialog (Mac) or a full-height sheet (iPhone) titled "Call <app>?", with
"App", "Does" and "With" and the arguments in the grey code box used by approval cards. Run and Cancel keep
Grok Bot's words. The whole dialog scrolls rather than the box, so Run comes after the last argument. The words
"isn't connected" follow Grok Bot's example.

Sixteenth pass (2026-12-13): live values on a Page

Seen for this pass: the text of xAI's "Pages" page only (a Page can hold "numbers that update from your connected
apps when someone opens the page"; the reader chooses "Allow live data" or "Keep snapshot"; a shared link or a
group chat "shows the values saved with it"; a button's call can update a value). No screenshot of a live value or
of the question was seen, so the look is ours. A live value is a small tile (Mac, two beside each other in the
side pane) or a full-width row (iPhone) of one fixed size: label, the value in the heavier weight, and one small
grey line that says "Live" with a green dot, "Reading…", or "Saved" with the reason. The size never changes, so
an answer arriving moves nothing. The question is a bar that stays at the bottom of the Page, with the two
choices in Grok Bot's words, the filled pill for "Allow live data". "Open" under the chat step that wrote a Page
is the same outlined pill as other links on the iPhone, with a document mark.

Seventeenth pass (2026-12-24): the chat itself, against other assistants

Seen for this pass: search summaries of Grok Bot's chat page and changelog, Grok Build's changelog, OpenAI's release
notes for ChatGPT and its pages about dots, and Meta's posts about Muse. The pages themselves and any screenshots
were not seen, so the behaviour is theirs and every look is ours.

- **A run that ended badly** (all of them have Retry): the last error card has "Try again", and a run you stopped
  has "Continue" beside "Stopped." Only the last one in a chat has the button.
- **A waiting message** (Grok Build and ChatGPT steer a running answer): "Send now" beside "Remove". It then says
  "Next: <Bot> takes it in after this step". The step that is running is never cut off.
- **The bar on a message**: reactions, then Edit and send again (yours) or Read aloud (the Bot's), Reply, Copy and
  the time. Editing puts the words, files and reply back in the box, as Grok Bot does, and asks before it replaces
  something half written; nothing in the chat is rewritten. The bar stays
  while a message is being read aloud.
- **Code**: its language and Copy above it, quiet colours, long lines scroll. Colours are the four `--c-` variables.
- **Formulas** are drawn as MathML in the text colour. "$5 and $10" is money and stays as written.
- **An empty chat** offers four starters. A starter fills the box with the part to replace selected; it never sends.
- **Scrolled up**: a round arrow over the box goes back to the end, and becomes a filled "New message" pill.
- **Files**: dropping works anywhere on the chat; what is attached shows as 56px tiles above the box, pictures as
  themselves.
- **Questions** ("Delete Pixel?") are the app's own window with a verb on the button, red when it destroys. The focus
  starts on Cancel, so a stray Return deletes nothing. Escape closes only the window on top.
- **Settings** keeps one size from pane to pane and its list stays in place. Shapes are two rows (7 + 6).
- **A Page's bar** is Share, Comment, Edit and "…" (rename, versions, print, delete).
- **First run** says that a Bot needs a model key and opens the place to add one.
- **Lost connection**: an amber pill at the top after 2.5 seconds, gone when it is back.
- **Loading** is grey outlines, shown only after a quarter of a second. Windows and menus arrive in 0.1 to 0.16 s;
  Reduce Motion turns that off.
- **Today and Record**: a two-part switch where the title was. "Working now" and "Coming up" are rows like the others on
  Today, on the iPhone too. The Record is one line per thing done: the Bot's face, what happened (coloured only when it was allowed, refused
  or went wrong), what it was about, and the time, under a heading per day. From Meta's words about Muse ("a full
  record of everything it has done and plans to do next, along with every permission you've approved"); no picture seen.
- **Allowed**: the third part of that switch. One grey group per Bot, a line per permission: the verb in grey, what it covers
  in the code face, "since Dec 15", and "Remove" at the right. No confirmation: the worst that can happen is being asked again.
- **Dragging in the sidebar**: the Bot fades where it was, the part it would go to is lit, and "Pin" and "Hide" appear as
  dashed places that stay in sight at the two ends of the list.
- **Settings**: at most three lines before the first control, the longer explanation in a fold called "How it works", and
  16 px more above a heading in the middle of a page.
- **What does not fit** is cut or broken on purpose: a name beside something else ends in "…" at its own end (a Hebrew
  name at its left), words in a card break anywhere, a wide table or a line of code scrolls in its own box. Nothing pushes
  a button out of the window.
- **Connect apps** starts with the apps, not with a form. "Connect" where signing in is enough, "Set up…" where a client ID
  is needed first. A connected app is a card: its state, one main action ("Sign in to Notion"), the Bots that may use it as
  chips, and what it can do folded away. The form for anything else comes last.
- **Putting files back** is one quiet line under the step that did it, never a warning: most deletions are meant. A file the Bot itself
  made within the hour is not mentioned, or tidying up would read as an accident.
- **Headings a Bot writes** keep their size on screen, but VoiceOver is told how they really nest: a reply that opens with "###"
  no longer skips two levels.
- **Stop everything** sits quietly at the top right of Today and does not ask first: it is for a moment of alarm, and Resume
  undoes it. Only the iPhone asks, where it is one stray tap away. While it holds, an amber band says so, and "Stopped"
  stands beside Today in the sidebar.
- **A sign-in that ran out** is a grey line over the message box with one button, as for a missing model key, and a row in
  Today. Not a dialog: the Bot's other work goes on.
- Long Bot names in Record and Allowed wrap instead of running off a narrow window.
- **Your bubble** in the light theme is the Bot's colour, darkened just enough for white words to reach 4.5:1 (blue
  1285ff becomes 0c73e0). The face and the Send button keep the colour itself.
- **Right-to-left**: a list, a quote and a one-line preview each take the side of their own words.
- **Only read** sits under the app's own switch in Details as a checkbox, since it is a limit on something switched on and
  not a second thing to switch on. It answers at once with what is left ("Atlas can use 1 of its 2 tools").
