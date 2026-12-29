import SwiftUI
import AVFoundation
import NaturalLanguage

private let toolLabels: [String: String] = [
    "phone_calendar": "Used the iPhone's calendar", "phone_reminders": "Used the iPhone's reminders", "phone_contacts": "Looked in the iPhone's contacts",
    "phone_location": "Read where the iPhone is", "phone_timer": "Used a timer on the iPhone", "phone_home": "Used Apple Home", "phone_health": "Read Apple Health", "connector_card": "Showed an app's card",
    "shell": "Ran a command", "read_file": "Read a file", "write_file": "Wrote a file", "list_dir": "Looked in a folder",
    "remember": "Saved to memory", "save_skill": "Saved a skill", "list_skills": "Listed skills", "read_skill": "Loaded a skill",
    "create_routine": "Created a routine", "browser_open": "Opened a page", "browser_read": "Read the page", "browser_click": "Clicked",
    "browser_type": "Typed", "browser_sign_in": "Signed in", "browser_key": "Pressed a key", "browser_back": "Went back", "browser_select": "Chose an option", "browser_scroll": "Scrolled",
    "browser_look": "Looked at the page", "view_image": "Looked at a picture",
    "connector_list_tools": "Checked a connector", "connector_call": "Used a connector", "message_bot": "Messaged a Bot",
    "page_save": "Wrote a Page", "page_read": "Read a Page",
    "ask_user": "Asked you", "suggest_routine": "Suggested a routine", "send_file": "Sent a file", "create_image": "Created a picture", "create_watch": "Set up a watch",
    "web_search": "Searched the web", "forget": "Removed from memory",
    "list_routines": "Looked at routines", "update_routine": "Changed a routine", "set_notifications": "Changed notifications",
]
private let decided: [String: String] = ["once": "Allowed", "always": "Always allowed", "deny": "Denied", "expired": "Expired", "stopped": "Stopped", "auto": "Auto-approved"]

/// How an answered approval reads; a draft of an outgoing message was sent or discarded, not allowed or denied.
private func decidedLabel(_ item: ChatItem) -> String { answerLabel(item.status ?? "", draft: !item.draft.isEmpty, edited: item.edited) }
/// The same for a line of the record, which has no chat item.
func answerLabel(_ status: String, draft: Bool, edited: Bool) -> String {
    if draft {
        if status == "once" || status == "always" { return edited ? "Sent with your edits" : "Sent" }
        if status == "deny" { return "Discarded" }
        if status == "saved" { return "Saved to Pages, not sent" }
    }
    return decided[status] ?? status
}
/// What a finished step did: "Ran a command".
func stepLabel(tool: String, status: String) -> String { status == "error" ? "Did not finish" : toolLabels[tool] ?? tool }

/// A Bot's working steps (thinking, tool calls, approvals already decided) come in runs between messages. A run
/// of two or more shows as one "N steps" line, as on the Mac. A pending card is never a step.
func isStep(_ item: ChatItem) -> Bool {
    item.kind == "thinking" || item.kind == "tool" || (item.kind == "approval" && item.status != "pending")
}
enum ChatEntry: Identifiable {
    case item(ChatItem), steps([ChatItem])
    var id: String { switch self { case .item(let item): item.id; case .steps(let steps): "steps-" + (steps.first?.id ?? "") } }
    var first: ChatItem { switch self { case .item(let item): item; case .steps(let steps): steps[0] } }
    var last: ChatItem { switch self { case .item(let item): item; case .steps(let steps): steps[steps.count - 1] } }
}
func withSteps(_ items: [ChatItem]) -> [ChatEntry] {
    var runs: [[ChatItem]] = []
    for item in items {
        if isStep(item), let lastRun = runs.last, isStep(lastRun[0]), lastRun[0].botId == item.botId { runs[runs.count - 1].append(item) }
        else { runs.append([item]) }
    }
    return runs.map { $0.count > 1 ? .steps($0) : .item($0[0]) }
}

/// "Today 8:00 AM", "Yesterday 2:24 PM", "Tuesday 8:57 PM", then "12 Nov, 9:00 AM".
func stampText(_ ts: Double) -> String {
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    let time = date.formatted(date: .omitted, time: .shortened)
    if calendar.isDateInToday(date) { return "Today \(time)" }
    if calendar.isDateInYesterday(date) { return "Yesterday \(time)" }
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: .now)).day ?? 99
    if days < 7 { return "\(date.formatted(.dateTime.weekday(.wide))) \(time)" }
    return "\(date.formatted(.dateTime.day().month(.abbreviated))), \(time)"
}

struct ChatView: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    /// What was typed here and not sent comes back with the chat.
    @State private var draft: String
    init(botId: String) {
        self.botId = botId
        _draft = State(initialValue: Drafts.load(Drafts.key(bot: botId)))
    }
    @State private var typing = false
    @State private var loadingEarlier = false
    @State private var overflows = false
    /// True while the conversation is scrolled well back from its latest message.
    @State private var away = false
    /// False until the chat's messages are in and it sits at the latest: until then it is not shown, so opening a
    /// chat never shows the conversation rolling down to the end.
    @State private var placed = false
    @State private var attached: [Attachment] = []
    /// Counts the times the message field was filled with another message, so a file still on its way to the Mac
    /// for what was there before does not land in it.
    @State private var filled = 0
    /// A message to write again that waits for "Replace", because the message field already holds something.
    @State private var replacing: ChatItem?
    /// The message the next one answers, chosen with Reply in a message's menu.
    @State private var replyTo: ChatItem?
    @State private var uploading = 0
    @StateObject private var dictation = Dictation()
    @State private var dictationBase = ""
    /// The card that was waiting when the message in the field was begun: a "yes" meant for something else must not
    /// land on one that has just come up.
    @State private var begunAt = ""
    /// A message opened to select part of its text.
    @State private var selecting: ChatItem?
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var dialogs = BotDialogs()
    @EnvironmentObject private var nav: Nav

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var items: [ChatItem] { model.items[botId] ?? [] }
    private var waitingOnCard: Bool { items.contains { ($0.kind == "approval" || $0.kind == "secure_form") && $0.status == "pending" } }

    /// The one card a typed yes or no can answer; with two waiting, neither.
    private var openCard: ChatItem? {
        let cards = items.filter { $0.kind == "approval" && $0.status == "pending" }
        return cards.count == 1 ? cards[0] : nil
    }
    /// What sending `text` does when it is a plain yes or no for the waiting card, in words, and the answer it gives.
    /// No answer means the card has to be looked at or pressed first. Nil: an ordinary message.
    private func typedAnswer(_ text: String) -> (says: String, answer: Bool?)? {
        guard let card = openCard, card.id == begunAt, attached.isEmpty, uploading == 0, replyTo == nil,
              let said = YesNo.read(text, draft: !card.draft.isEmpty) else { return nil }
        if away { return ("Scroll down to what this answers first.", nil) }
        if !said { return (card.draft.isEmpty ? "Send denies this." : "Send discards the draft above.", false) }
        if card.macOnly { return ("This can only be allowed on the Mac.", nil) }
        // What was changed in a draft is held by its card, so the card's own button sends it.
        if !card.draft.isEmpty { return ("Use Send on the draft above.", nil) }
        return ("Send allows this once.", true)
    }
    /// True when `text` was an answer to the card, and not a message.
    private func answered(_ text: String) -> Bool {
        guard let typed = typedAnswer(text), let card = openCard else { return false }
        guard let allow = typed.answer else { draft = text; Haptics.warn(); return true }
        Haptics.tap()
        Task {
            if await model.decide(card.id, allow: allow) { if allow { Haptics.done() } } else if draft.isEmpty { draft = text }
        }
        return true
    }
    private var aboveField: AnyView? {
        let typed = typedAnswer(draft)
        if attached.isEmpty, uploading == 0, replyTo == nil, typed == nil { return nil }
        return AnyView(VStack(alignment: .leading, spacing: 6) {
            if let typed { Text(typed.says).font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 18).padding(.top, 10) }
            if let replyTo { ReplyingBar(item: replyTo, botName: bot?.name ?? "") { self.replyTo = nil } }
            if !attached.isEmpty || uploading > 0 { AttachmentStrip(attached: $attached, uploading: uploading) }
        })
    }

    private enum Row: Identifiable {
        case stamp(Double), entry(ChatEntry), working
        var id: String { switch self { case .stamp(let ts): "stamp-\(ts)"; case .entry(let entry): entry.id; case .working: "working" } }
    }
    /// The conversation with a time stamp wherever more than half an hour passed, as on the Mac.
    private var rows: [Row] {
        var out: [Row] = [], last = 0.0
        // While the Bot works, its thinking and its steps stay out of the chat: the line at the bottom says what
        // it is doing. They take their place, folded, once the run is over.
        var shown = items.filter { !$0.waiting }   // those come after everything, under the line that says it works
        if bot?.running == true, let asked = shown.lastIndex(where: { $0.kind == "user" && !$0.unsent }) {
            shown = Array(shown[...asked]) + shown[(asked + 1)...].filter { $0.kind != "thinking" && $0.kind != "tool" }
        }
        for entry in withSteps(shown) {
            if entry.first.ts - last > 30 * 60 * 1000 { out.append(.stamp(entry.first.ts)) }
            last = entry.last.ts
            out.append(.entry(entry))
        }
        if bot?.running == true, !waitingOnCard { out.append(.working) }
        // In the same list as the rest: a message whose turn comes moves up in it, and is one view all along.
        return out + items.filter(\.waiting).map { .entry(.item($0)) }
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        if model.more[botId] == true {
                            Button {
                                loadingEarlier = true
                                Task { await model.loadEarlier(botId); loadingEarlier = false }
                            } label: { Text(loadingEarlier ? "Loading…" : "Load earlier messages") }
                                .buttonStyle(PillButtonStyle(kind: .quiet)).disabled(loadingEarlier)
                                .frame(maxWidth: .infinity).padding(.bottom, 6)
                        }
                        // Not laid out while the chat is still being fetched: it would take up room the messages
                        // then do not, and a short conversation would open pushed down the screen.
                        if items.isEmpty, placed || model.items[botId] != nil, let bot {
                            VStack(spacing: 10) {
                                BotAvatar(bot: bot, size: 72)
                                Text(bot.name).font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                                // A chat that could not be fetched is not an empty one, and does not say it is.
                                Text(model.items[botId] == nil ? "This conversation will show as soon as your Mac is reachable."
                                     : "Give \(bot.name) one job: what you want back, where to look, and when to check with you.")
                                    .font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                                if model.items[botId] != nil {
                                    Starters(browser: bot.browser) { text in
                                        Haptics.tap()
                                        // Whatever is being written already stays.
                                        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { draft = text }
                                    }
                                    .padding(.top, 10)
                                }
                            }
                            .frame(maxWidth: .infinity).padding(.top, typing ? 24 : 70).padding(.horizontal, 12)
                        }
                        ForEach(rows) { row in
                            switch row {
                            case .stamp(let ts):
                                Text(stampText(ts)).font(.tiny).foregroundStyle(Theme.muted)
                                    .frame(maxWidth: .infinity).padding(.top, 10).padding(.bottom, 2)
                            case .entry(.item(let item)):
                                VStack(alignment: .leading, spacing: 8) { ItemRow(item: item, bot: bot, last: item.id == items.last { !$0.unsent }?.id) }
                                    .modifier(Arriving(id: item.id, mine: item.kind == "user"))
                                    .id(item.id)
                            case .entry(.steps(let steps)):
                                StepsRow(steps: steps, bot: bot).id("steps-" + steps[0].id)
                            case .working:
                                // The answer is not written out as it comes: the Bot's face and moving dots say it is
                                // working, and the finished answer arrives in one piece.
                                if let bot {
                                    HStack(spacing: 8) {
                                        BotAvatar(bot: bot, size: 22)
                                        WorkingDots()
                                        Text(model.activity[botId] ?? "Working").font(.small).foregroundStyle(Theme.muted)
                                            .contentTransition(.opacity).animation(.easeInOut(duration: 0.2), value: model.activity[botId])
                                    }
                                    .padding(.leading, 4).padding(.top, 2)
                                    .transition(.opacity)
                                    .accessibilityElement(children: .ignore)
                                    .accessibilityLabel("\(bot.name): \(model.activity[botId] ?? "Working")")
                                }
                            }
                        }
                        if let bot, bot.queuedOther > 0 {
                            Text("\(bot.queuedOther) other \(bot.queuedOther == 1 ? "job is" : "jobs are") waiting for \(bot.name) to finish")
                                .font(.tiny).foregroundStyle(Theme.muted).frame(maxWidth: .infinity)
                        }
                        // The end is a little taller than nothing, so the latest message stops clear of the fade.
                        Color.clear.frame(height: 12).id("end")
                    }
                    .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 2)
                    .opacity(placed ? 1 : 0)
                }
                // Messages fade out under the top bar and above the message field instead of being cut off.
                .edgeFade(top: 14, bottom: 16)
                // Scrolled back through the conversation: a round button brings the latest back.
                .overlay(alignment: .bottom) {
                    if away {
                        Button { withAnimation(.easeOut(duration: 0.3)) { proxy.scrollTo("end", anchor: .bottom) } } label: {
                            RoundIcon(symbol: "arrow.down", size: 38)
                        }
                        .buttonStyle(PressStyle())
                        .padding(.bottom, 10)
                        .transition(.scale(scale: 0.7).combined(with: .opacity))
                        .accessibilityLabel("Go to the latest message")
                    }
                }
                .onScrollGeometryChange(for: Bool.self) { g in
                    g.contentSize.height - g.contentOffset.y - g.containerSize.height + g.contentInsets.bottom > 420
                } action: { _, now in withAnimation(.spring(response: 0.3, dampingFraction: 0.75)) { away = now } }
                // While the Mac is out of reach a line says so under the top bar. It is an inset of the conversation,
                // not a row above it: a view above the conversation, even an empty one, pushes its first message down.
                .safeAreaInset(edge: .top, spacing: 0) { ConnectionBanner() }
                // A chat opens at its latest message, and rows measured late above it do not move what is on screen.
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .sizeChanges)
                .scrollDismissesKeyboard(.interactively)
                // Scrolling to the end is only asked for once the conversation is taller than the screen. Asked of a
                // short one, iOS keeps the request and pushes the whole conversation down when an alert next opens.
                .onScrollGeometryChange(for: Bool.self) { g in g.contentSize.height > g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom } action: { _, now in
                    overflows = now
                    if now { toLatest(proxy) }
                }
                // Only a message that arrives while the chat is open slides into view; the first load does not.
                .onChange(of: items.last?.id) {
                    if overflows && placed { withAnimation(.easeOut(duration: 0.3)) { toLatest(proxy) } }
                    // An answer landing in the open chat is felt as well as seen.
                    if placed, scenePhase == .active, items.last?.kind == "assistant" { Haptics.soft() }
                }
                // Keep the latest in view when the keyboard comes up, whether for a message or for a sign-in form,
                // and when photos or files are added above the message field.
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
                }
                .onChange(of: attached.count + uploading) {
                    Task { try? await Task.sleep(for: .milliseconds(150)); if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                }
                .task {
                    // Opened before, its messages are already here: show them at once, at the latest, while the
                    // newest are fetched. Opened for the first time: the same once they have come.
                    // What came in before this chat was opened is not shown arriving: only what comes from now on.
                    model.fresh.subtract(items.map(\.id))
                    if !items.isEmpty { await place(proxy) }
                    await model.open(botId)
                    if !placed { model.fresh.subtract(items.map(\.id)); await place(proxy) }
                }
            }
            // The Mac is back in reach: fetch what was said meanwhile, or the chat itself if it never loaded.
            .onChange(of: model.online) { if model.online { Task { await model.open(botId, going: false) } } }
            // Anything put here from outside (a link, Siri, "Add to chat") lands in the message field.
            .onChange(of: draft) {
                Drafts.save(Drafts.key(bot: botId), draft)
                if draft.isEmpty { begunAt = openCard?.id ?? "" }
            }
            .onChange(of: openCard?.id, initial: true) { if draft.isEmpty { begunAt = openCard?.id ?? "" } }
            .onReceive(NotificationCenter.default.publisher(for: Prefill.arrived)) { note in
                if note.userInfo?["botId"] as? String == botId, let text = note.userInfo?["text"] as? String { draft = text }
            }
            // Files that "Open in KodeBots" brought from the share sheet are attached here, ready to send.
            .onReceive(NotificationCenter.default.publisher(for: Handoffs.arrived)) { note in
                if note.userInfo?["botId"] as? String == botId { Task { await attachHandedOver() } }
            }
            .task { await attachHandedOver() }
            if let bot, let why = model.noModel(bot) ?? model.signInsNeeded(bot) {
                Text(why).font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.vertical, 6)
            }
            Composer(placeholder: "Ask \(bot?.name ?? "")", draft: $draft, running: bot?.running == true,
                     send: { text in
                         // Sending ends dictation there: words still on their way would land in the emptied field.
                         dictation.stop()
                         if answered(text) { return }
                         let going = attached, answering = replyTo
                         attached = []
                         replyTo = nil
                         Haptics.tap()
                         Task {
                             // If it did not go out, put the message back so nothing typed or attached is lost.
                             if !(await model.send(text, files: going.map(\.file.path), to: botId, replyTo: answering?.id)) {
                                 attached = going; replyTo = answering; if draft.isEmpty { draft = text }
                                 if !model.online { Haptics.warn(); model.confirm("Not sent: can't reach your Mac", symbol: "wifi.slash") }
                             }
                         }
                     },
                     stop: { Task { await model.stop(botId) } },
                     focused: { typing = $0 },
                     above: aboveField,
                     leading: AnyView(AttachButton(room: 10 - attached.count - uploading) { name, data, thumb in await attach(name, data, thumb) }),
                     hasAttachments: !attached.isEmpty, busy: uploading > 0,
                     dictate: { toggleDictation() }, dictating: dictation.on, focusTurn: filled)
                .alert("Replace what you're writing?", isPresented: Binding(get: { replacing != nil }, set: { if !$0 { replacing = nil } }), presenting: replacing) { item in
                    Button("Replace", role: .destructive) { fill(with: item) }
                    Button("Cancel", role: .cancel) {}
                } message: { _ in Text("The message field already holds something you have not sent.") }
        }
        .background(Theme.bg)
        .environment(\.mineTint, bot?.color)
        .environment(\.replyAction, { item in replyTo = item })
        .environment(\.selectAction, { item in selecting = item })
        .environment(\.editAction, { item in edit(item) })
        .sheet(item: $selecting) { item in SelectTextSheet(text: item.text ?? "", botId: botId) }
        // A shortcut opened this chat to dictate: start once the chat is on screen.
        .onReceive(Launch.shared.$action) { action in
            guard let action, Launch.shared.botId(of: action) == botId else { return }
            Launch.shared.action = nil
            Task {
                try? await Task.sleep(for: .milliseconds(450))
                switch action {
                case .dictate: if !dictation.on { toggleDictation() }
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            // As in the reference: the Bot's name sits right after the back button and opens its profile,
            // where everything the old "…" menu held now lives. Touch and hold it for the same list.
            ToolbarItem(placement: .topBarLeading) {
                if let bot {
                    NavigationLink(value: Route.details(botId)) {
                        HStack(spacing: 8) {
                            BotAvatar(bot: bot, size: 26)
                            Text(bot.name).font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                        }
                        .padding(.leading, 2).padding(.trailing, 8)
                        .frame(maxWidth: 230, alignment: .leading).fixedSize()
                    }
                    .buttonStyle(.plain)
                    .contextMenu { BotMenuItems(bot: bot, dialogs: dialogs) }
                    .accessibilityLabel("\(bot.name), profile")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink(value: Route.computer(botId)) { Image(systemName: "display").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.text) }
                    .accessibilityLabel("Computer")
            }
        }
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .botDialogs(dialogs, onDeleted: { nav.home() })
        .onChange(of: dictation.problem) { if let problem = dictation.problem { model.error = problem; dictation.problem = nil } }
        .onAppear { model.showing = botId }
        .onDisappear { dictation.stop(); MemoAudio.shared.stop(); if model.showing == botId { model.showing = nil } }
    }
}

extension ChatView {
    /// Lets the rows lay out, puts the latest message in view, then shows the chat.
    fileprivate func place(_ proxy: ScrollViewProxy) async {
        try? await Task.sleep(for: .milliseconds(50))
        if overflows { proxy.scrollTo("end", anchor: .bottom) }
        withAnimation(.easeOut(duration: 0.18)) { placed = true }
    }

    /// Brings the latest into view. An answer that has just arrived is shown from its first line, so a long one
    /// is read from the top; a short one sits at the end as before. Anything else goes to the end.
    fileprivate func toLatest(_ proxy: ScrollViewProxy) {
        if placed, let last = items.last, last.kind == "assistant" { proxy.scrollTo(last.id, anchor: .top) }
        else { proxy.scrollTo("end", anchor: .bottom) }
    }

    /// The microphone in the message field: what you say is written into the field, for you to read and send.
    fileprivate func toggleDictation() {
        if dictation.on { dictation.stop(); return }
        dictationBase = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        dictation.heard = { text in draft = dictationBase.isEmpty ? text : dictationBase + " " + text }
        Task { await dictation.start() }
    }

    /// "Edit and send again": your message goes back into the message field. What the field already holds is only
    /// replaced if you say so, and that is asked before anything else happens.
    fileprivate func edit(_ item: ChatItem) {
        dictation.stop()   // words still on their way would land on top of it
        if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attached.isEmpty || uploading > 0 { replacing = item } else { fill(with: item) }
    }

    fileprivate func fill(with item: ChatItem) {
        let before = draft, had = Set(attached.map(\.id))
        let answered = item.replyTo.flatMap { quote in items.first { $0.id == quote.id } }
        Task {
            // One no Bot has read is taken back first, so it does not go out twice. If that fails, because the Bot
            // has it by now or the Mac is out of reach, the field stays as it is.
            if item.notRead { guard await model.call("DELETE", "/items/\(item.id)", lost: "Not changed") != nil else { return } }
            // The Mac may take a moment: anything written or attached meanwhile is kept, after the message.
            let typed = draft == before ? "" : draft, added = attached.filter { !had.contains($0.id) }
            let words = [item.text ?? "", typed].filter { !$0.isEmpty }.joined(separator: "\n\n")
            draft = words
            Drafts.save(Drafts.key(bot: botId), words)   // also when this chat was left in that moment
            attached = Array((item.files.map { path in
                let image = PictureStore.isImage(path)
                return Attachment(file: Uploaded(path: path, name: FileView.name(path), image: image), thumb: image ? PictureStore.shared.cached(path).flatMap(Self.thumb) : nil)
            } + added).prefix(10))
            replyTo = answered
            filled += 1
            Haptics.tap()
            for path in item.files where PictureStore.isImage(path) {
                guard let at = attached.firstIndex(where: { $0.id == path && $0.thumb == nil }), let image = await PictureStore.shared.load(path, with: model) else { continue }
                if attached.indices.contains(at), attached[at].id == path { attached[at].thumb = Self.thumb(image) }
            }
        }
    }
    private static func thumb(_ image: UIImage) -> UIImage? { image.preparingThumbnail(of: CGSize(width: 160, height: 160)) }

    private func attachHandedOver() async {
        for file in Handoffs.files(for: botId) {
            let thumb = UIImage(data: file.data)?.preparingThumbnail(of: CGSize(width: 160, height: 160))
            await attach(file.name, file.data, thumb)
        }
    }

    /// Send one photo or file to the Mac now, so it is ready when the message goes out.
    fileprivate func attach(_ name: String, _ data: Data, _ thumb: UIImage?) async {
        guard attached.count + uploading < 10 else { return }
        uploading += 1
        defer { uploading -= 1 }
        let round = filled
        if let file = await model.attach(botId, name: name, data: data), round == filled { attached.append(Attachment(file: file, thumb: thumb)) }
    }
}

/// A message that arrives while its chat is open grows into place from its own corner and fades in, once.
/// Messages already there when the chat opens, and ones scrolled back into view, are simply shown.
struct Arriving: ViewModifier {
    let id: String
    let mine: Bool
    @EnvironmentObject private var model: AppModel
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var waiting = false

    func body(content: Content) -> some View {
        content
            .scaleEffect(waiting && !still ? 0.88 : 1, anchor: mine ? .bottomTrailing : .bottomLeading)
            .offset(y: waiting && !still ? 16 : 0)
            .opacity(waiting ? 0 : 1)
            .onAppear {
                guard model.fresh.remove(id) != nil else { return }
                waiting = true
                DispatchQueue.main.async {
                    withAnimation(still ? .easeOut(duration: 0.2) : .spring(response: 0.42, dampingFraction: 0.8)) { waiting = false }
                }
            }
    }
}

/// Three dots that rise one after another while a Bot works. They hold still when Reduce Motion is on.
struct WorkingDots: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var up = false

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<3, id: \.self) { n in
                Circle().fill(Theme.muted).frame(width: 6, height: 6)
                    .offset(y: up ? -3 : 2).opacity(up ? 1 : 0.4)
                    .animation(still ? nil : .easeInOut(duration: 0.45).repeatForever(autoreverses: true).delay(Double(n) * 0.15), value: up)
            }
        }
        .padding(.horizontal, 11).padding(.vertical, 10)
        .background(Theme.bubble, in: Capsule())
        .onAppear { if !still { up = true } }
        .accessibilityHidden(true)
    }
}

/// The message field, as in the reference: a round "+" floating at the left, then a white pill that floats on a
/// faint shadow. Inside its right end: a grey microphone that writes what you say into the field, and a black
/// button that is Send once there is something to send, and Stop while the Bot works.
struct Composer: View {
    let placeholder: String
    @Binding var draft: String
    let running: Bool
    let send: (String) -> Void
    let stop: () -> Void
    var focused: (Bool) -> Void = { _ in }
    /// A Bot's own chat can send photos and files: what is attached sits above the text, the "+" beside the field.
    var above: AnyView? = nil
    var leading: AnyView? = nil
    /// True when there is something to send besides text, and while that something is still on its way to the Mac.
    var hasAttachments = false
    var busy = false
    /// Starts or stops dictation into the field.
    var dictate: (() -> Void)? = nil
    var dictating = false
    /// Goes up when the field was filled with a message to write again: the keyboard comes up for it.
    var focusTurn = 0
    @FocusState private var typing: Bool
    @Environment(\.layoutDirection) private var around

    var body: some View {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let ready = (!text.isEmpty || hasAttachments) && !busy
        HStack(alignment: .bottom, spacing: 8) {
            if let leading { leading }
            VStack(alignment: .leading, spacing: 0) {
                if let above { above }
                HStack(alignment: .bottom, spacing: 2) {
                    TextField("", text: $draft, prompt: Text(placeholder).foregroundStyle(Theme.faint), axis: .vertical)
                        .lineLimit(1...6).focused($typing).font(.callout).foregroundStyle(Theme.text)
                        // Hebrew is typed from the right. Only the alignment changes: the field itself stays as it
                        // is, so the keyboard stays up when the first letter decides the side.
                        .multilineTextAlignment(draft.readingDirection.map { $0 != around } == true ? .trailing : .leading)
                        .padding(.leading, 18).padding(.trailing, 4).padding(.vertical, 14)
                    if let dictate, dictating || !ready || text.isEmpty {
                        Button(action: dictate) {
                            Image(systemName: dictating ? "stop.fill" : "mic.fill").font(.system(size: dictating ? 12 : 15, weight: .medium))
                                .foregroundStyle(dictating ? Theme.onSolid : Theme.muted)
                                .frame(width: 34, height: 34).background(dictating ? Theme.danger : Theme.raised, in: Circle())
                                .frame(width: 40, height: 50).contentShape(Rectangle())
                        }
                        .accessibilityLabel(dictating ? "Stop dictation" : "Start dictation")
                        .buttonStyle(PressStyle())
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                    // Send and Stop grow in and out of the field's end rather than blinking in.
                    Group {
                        if running && !ready {
                            Button { Haptics.tap(); stop() } label: { face("stop.fill") }.accessibilityLabel("Stop")
                                .transition(.scale(scale: 0.6).combined(with: .opacity))
                        } else if ready {
                            Button { draft = ""; send(text) } label: { face("arrow.up") }.accessibilityLabel("Send")
                                .transition(.scale(scale: 0.6).combined(with: .opacity))
                        }
                    }
                    .buttonStyle(PressStyle())
                    .padding(.trailing, 6)
                }
            }
            .frame(minHeight: 50)
            .background(RoundedRectangle(cornerRadius: 25, style: .continuous).fill(Theme.float).floatShadow())
            .animation(.spring(response: 0.28, dampingFraction: 0.72), value: ready)
            .animation(.spring(response: 0.28, dampingFraction: 0.72), value: running)
            .animation(.spring(response: 0.28, dampingFraction: 0.72), value: dictating)
        }
        .padding(.horizontal, 14).padding(.top, 8).padding(.bottom, 8)
        .background(Theme.bg)
        .onChange(of: typing) { focused(typing) }
        .onChange(of: focusTurn) { typing = true }
    }

    private func face(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.system(size: 14, weight: .bold)).foregroundStyle(Theme.onSolid)
            .frame(width: 36, height: 36).background(Theme.solid, in: Circle())
            .frame(width: 40, height: 50).contentShape(Rectangle())
    }
}

/// A message bubble: the Bot's on the left in a soft fill, yours on the right in the solid colour.
/// Where "Reply" in a message's menu sends the message: set in a Bot's own chat, absent elsewhere.
private struct ReplyAction: EnvironmentKey { static let defaultValue: ((ChatItem) -> Void)? = nil }
extension EnvironmentValues {
    var replyAction: ((ChatItem) -> Void)? { get { self[ReplyAction.self] } set { self[ReplyAction.self] = newValue } }
}
/// Where "Select text" in a message's menu opens the message: set in a Bot's own chat.
private struct SelectAction: EnvironmentKey { static let defaultValue: ((ChatItem) -> Void)? = nil }
extension EnvironmentValues {
    var selectAction: ((ChatItem) -> Void)? { get { self[SelectAction.self] } set { self[SelectAction.self] = newValue } }
}
/// Where "Edit and send again" in the menu of your own message sends it: set in a Bot's own chat.
private struct EditAction: EnvironmentKey { static let defaultValue: ((ChatItem) -> Void)? = nil }
extension EnvironmentValues {
    var editAction: ((ChatItem) -> Void)? { get { self[EditAction.self] } set { self[EditAction.self] = newValue } }
}
let reactions = ["👍", "❤️", "😂", "😮", "🙏", "👎"]

struct Bubble<Content: View>: View {
    let mine: Bool
    /// The chat message shown, for its reaction and its press-and-hold menu (react, reply, copy).
    var item: ChatItem? = nil
    @ViewBuilder var content: Content
    @EnvironmentObject private var model: AppModel
    @Environment(\.mineTint) private var tint
    @Environment(\.colorScheme) private var scheme
    @Environment(\.replyAction) private var reply
    @Environment(\.selectAction) private var select
    @Environment(\.editAction) private var edit
    var body: some View {
        // In a Bot's own chat, yours is in that Bot's colour, in the light theme and the dark one. A colour so
        // dark that it would vanish on the dark page keeps the grey bubble there.
        let colored = mine && !(scheme == .dark && Theme.inky(hex: tint)) ? tint : nil
        content
            .font(.reading)
            .foregroundStyle(colored.map { Theme.on(hex: $0) } ?? (mine ? Theme.onBubbleUser : Theme.text))
            .padding(.horizontal, 16).padding(.vertical, 11)
            .background(colored.map { Theme.behindText(hex: $0) } ?? (mine ? Theme.bubbleUser : Theme.bubble), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contextMenu {
                if let item {
                    if !item.notRead { Menu {
                        ForEach(reactions, id: \.self) { emoji in
                            Button { react(item, item.reaction == emoji ? nil : emoji) } label: { Text(item.reaction == emoji ? "\(emoji)  ✓" : emoji) }
                        }
                    } label: { Label("React", systemImage: "face.smiling") } }
                    if let reply, !item.notRead { Button { reply(item) } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") } }
                    if let edit, item.kind == "user", item.origin == "chat", item.groupId.isEmpty {
                        Button { edit(item) } label: { Label(item.notRead ? "Edit" : "Edit and send again", systemImage: "pencil") }
                    }
                    if let text = item.text, !text.isEmpty {
                        if item.kind == "assistant" { Button { MemoAudio.shared.play(text, id: item.id) } label: { Label("Read aloud", systemImage: "speaker.wave.2") } }
                        Button { UIPasteboard.general.string = text; model.confirm("Copied") } label: { Label("Copy", systemImage: "doc.on.doc") }
                        if let select { Button { select(item) } label: { Label("Select text", systemImage: "text.cursor") } }
                    }
                    if item.reaction != nil { Button(role: .destructive) { react(item, nil) } label: { Label("Remove reaction", systemImage: "xmark") } }
                }
            }
            .overlay(alignment: mine ? .bottomTrailing : .bottomLeading) {
                if let emoji = item?.reaction {
                    Text(emoji).font(.system(size: 13)).padding(.horizontal, 6).padding(.vertical, 3)
                        .background(Theme.raised, in: Capsule()).overlay(Capsule().strokeBorder(Theme.bg, lineWidth: 2))
                        .offset(x: mine ? -8 : 8, y: 14)
                        .onTapGesture { if let item { react(item, nil) } }
                        .accessibilityLabel("Reaction \(emoji)")
                }
            }
            .padding(.bottom, item?.reaction == nil ? 0 : 12)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
            .padding(mine ? .leading : .trailing, 52)
    }

    private func react(_ item: ChatItem, _ emoji: String?) {
        Task { await model.call("POST", "/items/\(item.id)/react", ["emoji": emoji ?? NSNull()]) }
    }
}

/// The start of the message a reply answers, at the top of the reply.
struct QuoteView: View {
    let quote: ReplyQuote
    var body: some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 1.5).frame(width: 3)
            VStack(alignment: .leading, spacing: 1) {
                Text(quote.who).font(.caption.weight(.semibold))
                Text(quote.text).font(.caption).lineLimit(2)
            }
        }
        .opacity(0.85)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, 4)
    }
}

struct ItemRow: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    let bot: Bot?
    /// Nothing came after it, so a run that failed or was stopped here can be picked up.
    var last = false

    var body: some View {
        switch item.kind {
        case "user":
            if item.origin == "chat" || item.origin == nil {
                // Photos you sent show as pictures above the message; other files stay as named chips inside it.
                let photos = item.files.filter { PictureStore.isImage($0) }
                if !photos.isEmpty { PictureStrip(paths: photos, trailing: true) }
                Bubble(mine: true, item: item) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let via = item.via { Text("via \(via)").font(.caption).opacity(0.78) }
                        if let quote = item.replyTo { QuoteView(quote: quote) }
                        Text(item.text ?? "")
                        ForEach(item.files.filter { !PictureStore.isImage($0) }, id: \.self) { path in
                            NavigationLink(value: Route.file(path)) { FileChip(path: path) }.buttonStyle(.plain)
                        }
                    }
                    .modifier(Reading(direction: (item.text ?? "").readingDirection))
                }
                .opacity(item.notRead ? 0.6 : 1)
                if item.notRead { NotReadRow(item: item, botName: bot?.name ?? "the Bot") }
            } else if item.origin == "routine" || (item.origin == "webhook" && item.started == "watch") {
                // A routine or a watch sends the same instructions every run: one line, and a tap shows them.
                StartedRow(label: "\(item.origin == "routine" ? "Routine" : "Watch") · \(item.routineName ?? "")", text: item.text ?? "")
            } else {
                // Work that started without you: a webhook, or another Bot asking.
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.origin == "bot" ? "From \(item.from ?? "a Bot")" : "\(item.origin == "webhook" ? (item.started == "watch" ? "Watch" : "Webhook") : "Routine") · \(item.routineName ?? "")")
                        .font(.tiny).foregroundStyle(Theme.muted)
                    Text(item.text ?? "").font(.reading).foregroundStyle(Theme.text)
                        .modifier(Reading(direction: (item.text ?? "").readingDirection, fill: true))
                }
                .padding(.horizontal, 13).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.trim.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
        case "assistant":
            Bubble(mine: false, item: item) {
                VStack(alignment: .leading, spacing: 8) {
                    if item.voice { MemoPlayer(id: item.id, text: item.text ?? "") }
                    MarkdownText(item.text ?? "")
                }
            }
            if !item.voice { StopReading(id: item.id) }
            if !item.pics.isEmpty { PictureStrip(paths: item.pics) }
            if !item.links.isEmpty { LinkStrip(links: item.links, botId: item.botId) }
        case "handoff":
            Bubble(mine: false, item: item) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.to.map { "Sent to \($0)" } ?? item.from.map { "Answer from \($0)" } ?? "Bot message").font(.caption2).foregroundStyle(Theme.muted)
                    Text(item.text ?? "").modifier(Reading(direction: (item.text ?? "").readingDirection, fill: true))
                }
            }
        case "thinking":
            TraceRow(label: "Thought", detail: nil, failed: false, body: item.text, cut: false)
        case "tool":
            TraceRow(label: item.status == "running" ? "Working" : item.status == "error" ? "Did not finish" : (toolLabels[item.tool ?? ""] ?? item.tool ?? ""),
                     detail: item.summary, failed: item.status == "error", body: item.output, cut: item.outputTruncated)
            if !item.pics.isEmpty { PictureStrip(paths: item.pics) }
            PageOpenLink(item: item, bot: bot)
        case "approval":
            if item.status == "pending" { if item.draft.isEmpty { ApprovalCard(item: item) } else { DraftCard(item: item) } } else {
                HStack(spacing: 5) {
                    Text(decidedLabel(item))
                        .foregroundStyle(item.status == "deny" || item.status == "expired" ? Theme.danger : Theme.text)
                    Text("· \(item.title ?? toolLabels[item.tool ?? ""]?.lowercased() ?? item.tool ?? "")").foregroundStyle(Theme.muted).lineLimit(1)
                }
                .font(.small).padding(.leading, 4)
            }
        case "question": QuestionCard(item: item)
        case "suggestion": SuggestedCard(item: item)
        case "file": FileCard(item: item)
        case "connector": ConnectorCard(item: item)
        case "call": CallCard(item: item, bot: bot)
        case "secure_form":
            if item.status == "pending" { SecureFormCard(item: item) } else {
                HStack(spacing: 5) {
                    Text(item.status == "filled" ? "Filled into the page" : "Sign-in form closed").foregroundStyle(item.status == "filled" ? Theme.text : Theme.danger)
                    Text("· \(item.site ?? "")").foregroundStyle(Theme.muted).lineLimit(1)
                }
                .font(.small).padding(.leading, 4)
            }
        case "divider":
            Text(item.text ?? "").font(.tiny).foregroundStyle(Theme.muted).frame(maxWidth: .infinity).multilineTextAlignment(.center).padding(.vertical, 4)
            if last, item.retry, bot?.running != true { AgainButton(item: item, word: "Continue").frame(maxWidth: .infinity) }
        case "error":
            ErrorRow(item: item, running: bot?.running == true)
        default:
            EmptyView()
        }
    }
}

/// "Try again" under an error, "Continue" after a stop: the Bot carries on from the last step it finished.
struct AgainButton: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    let word: String
    @State private var busy = false

    var body: some View {
        Button {
            busy = true; Haptics.tap()
            Task {
                // Refused: the chat has moved on, so show it as it is now, without this button.
                if await model.call("POST", "/items/\(item.id)/retry", lost: "Not tried again") == nil, model.online { await model.open(item.botId, going: false) }
                busy = false
            }
        } label: { Label(word, systemImage: "arrow.clockwise") }
            .buttonStyle(PillButtonStyle()).disabled(busy)
            .accessibilityHint("Carries on from the last finished step. Nothing is sent or done twice.")
    }
}

/// Four ways to begin, in a chat with nothing in it. A tap puts the words in the message field; it never sends.
struct Starters: View {
    let browser: Bool
    let pick: (String) -> Void
    private static let all: [(symbol: String, name: String, text: String, browser: Bool)] = [
        ("sun.max", "Plan my day", "Help me plan today. Ask me what is on my plate, then give me a short plan in order.", false),
        ("magnifyingglass", "Look something up", "Find the best options for … Compare the top three in a table, with links, and say which one you would pick.", true),
        ("pencil", "Draft something", "Draft a message to … about … Keep it short and friendly, and show it to me first.", false),
        ("clock", "Do it every week", "Every Monday at 9:00, …", false),
        ("doc", "Work through a file", "I've attached a file. Sum it up in five points and list what needs doing, by when.", false),
    ]

    var body: some View {
        VStack(spacing: 8) {
            ForEach(Self.all.filter { browser || !$0.browser }.prefix(4), id: \.name) { s in
                Button { pick(s.text) } label: {
                    HStack(spacing: 12) {
                        Image(systemName: s.symbol).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.muted).frame(width: 22)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(s.name).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
                            Text(s.text).font(.small).foregroundStyle(Theme.muted).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(Theme.bubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressStyle())
                .accessibilityHint("Puts this in the message field")
            }
        }
    }
}

/// Under the answer being read aloud: the way to stop it.
struct StopReading: View {
    let id: String
    @ObservedObject private var audio = MemoAudio.shared
    var body: some View {
        if audio.reading == id {
            Button { audio.stop() } label: { Label("Stop reading", systemImage: "stop.fill") }
                .buttonStyle(PillButtonStyle(kind: .quiet)).transition(.opacity)
        }
    }
}

/// What went wrong, with "Try again" while that still makes sense: it is the last thing in a Bot's own chat, the Mac
/// says it can be taken up again, and the Bot is not working.
struct ErrorRow: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    let running: Bool

    private var canRetry: Bool {
        item.retry && !running && item.groupId.isEmpty && model.items[item.botId]?.last { $0.kind != "divider" }?.id == item.id
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(item.text ?? "").font(.reading).foregroundStyle(Theme.danger)
            if canRetry {
                AgainButton(item: item, word: (item.text ?? "").hasPrefix("Stopped after") ? "Continue" : "Try again")
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 11).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.danger.opacity(0.09), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}

/// Under a message no Bot has read: why, and what you can do with it.
struct NotReadRow: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    let botName: String
    @State private var busy = false

    var body: some View {
        HStack(spacing: 14) {
            Text(item.soon ? "Next: after this step" : item.waiting ? "Waiting for \(botName)" : "Not sent").foregroundStyle(Theme.muted).lineLimit(1)
            if item.unsent { action("Send", "POST", "/items/\(item.id)/send") }
            // Taken in between two steps of what the Bot is doing now, instead of after all of it.
            if item.waiting, !item.soon { action("Send now", "POST", "/items/\(item.id)/now") }
            action("Remove", "DELETE", "/items/\(item.id)")
        }
        .font(.small).padding(.trailing, 6)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func action(_ title: String, _ method: String, _ path: String) -> some View {
        Button {
            busy = true; Haptics.tap()
            Task { await model.call(method, path); busy = false }
        } label: { Text(title).fontWeight(.medium).foregroundStyle(Theme.text).padding(.vertical, 6).contentShape(Rectangle()) }
            .buttonStyle(.plain).disabled(busy)
    }
}

/// What a card is about to do, in full: a long one is cut with a button under it that shows the rest, so
/// nothing is ever allowed without a way to read it.
struct WholeText: View {
    let text: String
    @State private var open = false
    @State private var full: CGFloat = 0
    @State private var shown: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(.mono).foregroundStyle(Theme.text).lineLimit(open ? nil : 16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
                // The same words without a limit, never drawn: taller than what is shown means some are cut off.
                .background(alignment: .topLeading) {
                    Text(text).font(.mono).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full = $0 }
                        .hidden().accessibilityHidden(true)
                }
            if open || full > shown + 2 {
                Button(open ? "Show less" : "Show all of it") { open.toggle() }
                    .font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.text).buttonStyle(.plain)
            }
        }
    }
}

struct ApprovalCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    @State private var busy = false

    private func answer(_ allow: Bool) {
        busy = true
        if !allow { Haptics.tap() }
        Task {
            // Felt as done only once the Mac has the answer.
            if await model.decide(item.id, allow: allow), allow { Haptics.done() }
            busy = false
        }
    }

    var body: some View {
        let title = item.title ?? toolLabels[item.tool ?? ""] ?? item.tool ?? ""   // older cards have no title of their own
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.origin == "chat" ? "Needs your OK" : "Needs your OK · started without you").font(.tiny).foregroundStyle(Theme.muted)
                Text(title.prefix(1).uppercased() + title.dropFirst()).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
            }
            if let summary = item.summary, !summary.isEmpty {
                // A watch's card is shown whole: the address it will fetch must never be cut off.
                Group { if item.tool == "create_watch" { Text(summary).font(.mono).foregroundStyle(Theme.text) } else { WholeText(text: summary) } }
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            if let reason = item.reason, !reason.isEmpty { Text(reason).font(.small).foregroundStyle(Theme.muted) }
            if let warning = item.warning, !warning.isEmpty {
                Text(warning).font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.warn)
                    .padding(.horizontal, 10).padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.warnBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            HStack(spacing: 8) {
                if !item.macOnly {
                    Button("Allow once") { answer(true) }.buttonStyle(PillButtonStyle(kind: .primary))
                }
                Button("Deny") { answer(false) }.buttonStyle(PillButtonStyle())
            }
            .disabled(busy)
            .padding(.top, 2)
            Text(item.macOnly ? "To allow this, answer on the Mac." : item.canAlways ? "To always allow this, answer on the Mac." : "This one asks every time.").font(.tiny).foregroundStyle(Theme.faint)
        }
        .chatCard()
    }
}

/// A Bot's browser has reached a sign-in page and asks for the login. What is typed here goes to the Mac, which
/// types it into the page: the Bot is never shown it, and this app does not keep it. The phone's own password
/// filler may still offer a saved login above the keyboard, which is the safest way to enter one.
struct SecureFormCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    @State private var username = ""
    @State private var password = ""
    @State private var busy = false

    var body: some View {
        let site = item.site ?? "the site"
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.origin == "chat" || item.origin == nil ? "Secure form" : "Secure form · started without you, expires in 30 minutes").font(.tiny).foregroundStyle(Theme.muted)
                Text("Sign in to \(site)").font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                Text("Never shown to your Bot. Filled directly to \(site).").font(.small).foregroundStyle(Theme.muted)
            }
            TextField("Username or email", text: $username)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.emailAddress).font(.callout).fieldBox()
            SecureField("Password", text: $password).font(.callout).fieldBox()
            HStack(spacing: 8) {
                Button(busy ? "Filling…" : "Fill") { fill() }.buttonStyle(PillButtonStyle(kind: .primary))
                    .disabled(busy || username.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty)
                Button("Cancel") { Task { busy = true; _ = await model.answerForm(item.id, cancel: true); busy = false } }.buttonStyle(PillButtonStyle()).disabled(busy)
            }
            .padding(.top, 2)
            Text("Used for this sign-in only. To save the login for next time, answer on the Mac.").font(.tiny).foregroundStyle(Theme.faint)
        }
        .chatCard()
    }

    private func fill() {
        Task {
            guard await Auth.confirm("Confirm sending this login to your Mac.") else { return }
            busy = true
            // The password leaves the field before it is sent, so it is never still on screen when the card
            // goes away, and the phone has nothing left to offer to save.
            let secret = password
            password = ""
            if await model.answerForm(item.id, username: username.trimmingCharacters(in: .whitespaces), password: secret) { username = "" }
            busy = false
        }
    }
}

/// A run of steps folded into one line: how many, and what kinds. A tap opens them all. While folded, a step
/// still running or one that did not finish stays visible under the line, as do pictures the steps made.
struct StepsRow: View {
    let steps: [ChatItem]
    let bot: Bot?
    @State private var open = false

    private func label(_ item: ChatItem) -> String {
        if item.kind == "thinking" { return "Thought" }
        if item.kind == "approval" { return decidedLabel(item) }
        if item.status == "running" { return "Working" }
        if item.status == "error" { return "Did not finish" }
        return toolLabels[item.tool ?? ""] ?? item.tool ?? ""
    }
    private var outline: String {
        var order: [String] = [], counts: [String: Int] = [:]
        for step in steps { let l = label(step); if counts[l] == nil { order.append(l) }; counts[l, default: 0] += 1 }
        return order.map { counts[$0]! > 1 ? "\($0) ×\(counts[$0]!)" : $0 }.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.snappy(duration: 0.18)) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.trim)
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Text("\(steps.count) steps").font(.small).foregroundStyle(Theme.muted).fixedSize()
                    Text(outline).font(.small).foregroundStyle(Theme.faint).lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(steps.count) steps: \(outline)")
            .accessibilityHint(open ? "Hides the steps" : "Shows the steps")
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(steps) { ItemRow(item: $0, bot: bot) }
                }
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 2).padding(.leading, 4) }
            } else {
                ForEach(steps.filter { $0.kind == "tool" && ($0.status == "running" || $0.status == "error") }) { ItemRow(item: $0, bot: bot) }
                // A Page written in these steps: one link each, for its last writing.
                ForEach(steps.enumerated().filter { n, st in st.tool == "page_save" && st.status == "done" && !steps[(n + 1)...].contains { $0.tool == "page_save" && $0.summary == st.summary } }.map(\.element)) {
                    PageOpenLink(item: $0, bot: bot)
                }
                let pics = steps.flatMap { $0.kind == "tool" ? $0.pics : [] }
                if !pics.isEmpty { PictureStrip(paths: pics) }
            }
        }
    }
}

/// Under the step that wrote a Page: a link that opens that Page, as in Grok Bot. Not in a group chat, where a
/// Page's buttons and live values have no place; and not once the Page is gone or renamed.
struct PageOpenLink: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    let bot: Bot?

    var body: some View {
        if item.kind == "tool", item.tool == "page_save", item.status == "done", item.groupId.isEmpty, let bot, let title = item.summary,
           let ref = model.extras[bot.id]?.pages.first(where: { $0.title.caseInsensitiveCompare(title) == .orderedSame }) {
            NavigationLink(value: Route.page(bot: bot.id, id: ref.id)) {
                Label("Open “\(ref.title)”", systemImage: "doc.text").font(.small).lineLimit(1)
            }
            .buttonStyle(PillButtonStyle(kind: .outlined)).padding(.leading, 4)
        }
    }
}

/// What a routine or a watch asked, folded to its name. A tap shows the instructions, in the dashed box that marks
/// work that started without you.
struct StartedRow: View {
    let label: String
    let text: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.snappy(duration: 0.18)) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.trim)
                        .rotationEffect(.degrees(open ? 90 : 0))
                    Text(label).font(.small).foregroundStyle(Theme.muted).lineLimit(1).truncationMode(.tail)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(label)
            .accessibilityHint(open ? "Hides the instructions" : "Shows the instructions")
            if open {
                Text(text).font(.reading).foregroundStyle(Theme.text).textSelection(.enabled)
                    .padding(.horizontal, 13).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                    .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.trim.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
        }
        .padding(.leading, 4)
    }
}

/// One step the Bot took: a short label, what it was about, and, on a tap, what came back.
struct TraceRow: View {
    let label: String
    let detail: String?
    let failed: Bool
    let body_: String?
    let cut: Bool
    @State private var open = false

    init(label: String, detail: String?, failed: Bool, body: String?, cut: Bool) {
        self.label = label; self.detail = detail; self.failed = failed; self.body_ = body; self.cut = cut
    }
    private var hasMore: Bool { !(body_ ?? "").isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(.snappy(duration: 0.18)) { open.toggle() } } label: {
                HStack(spacing: 6) {
                    if hasMore {
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(Theme.trim)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    Text(label).font(.small).foregroundStyle(failed ? Theme.danger : Theme.muted)
                    if let detail, !detail.isEmpty {
                        Text(detail).font(.mono).foregroundStyle(Theme.faint).lineLimit(1).truncationMode(.tail)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(!hasMore)
            .accessibilityHint(hasMore ? (open ? "Hides the details" : "Shows the details") : "")
            if open, let text = body_ {
                ScrollView {
                    Text(text + (cut ? "\n\n[The rest is cut on the phone. See it all on the Mac.]" : ""))
                        .font(.mono).foregroundStyle(Theme.text).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(10)
                }
                .frame(maxHeight: 280)
                .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
        .padding(.leading, 4)
    }
}

/// A file sent with a message: its name, as a small card.
struct FileChip: View {
    let path: String
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "doc").font(.system(size: 12, weight: .medium))
            // Uploads are stored as "uploads/<id>-<name>"; show the name.
            Text(path.replacingOccurrences(of: #"^uploads/[a-z0-9]+-"#, with: "", options: .regularExpression)).font(.small).lineLimit(1)
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .padding(.top, 3)
    }
}

/// Above the message field while replying: what the next message answers, and a way to stop replying.
struct ReplyingBar: View {
    let item: ChatItem
    let botName: String
    let cancel: () -> Void
    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "arrowshape.turn.up.left").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.muted)
            (Text("Replying to \(item.kind == "user" ? "yourself" : botName)  ").font(.small.weight(.semibold)).foregroundStyle(Theme.text)
             + Text((item.text ?? "").replacingOccurrences(of: "\n", with: " ")).font(.small).foregroundStyle(Theme.muted))
                .lineLimit(1)
            Spacer(minLength: 4)
            Button(action: cancel) { Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.muted).frame(width: 26, height: 26) }
                .accessibilityLabel("Cancel reply")
        }
        .padding(.leading, 12).padding(.vertical, 4)
        .background(Theme.bubble, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 12)
    }
}

/// A voice memo from a Bot: tap to hear its words read by this phone's own voice. Nothing is recorded.
struct MemoPlayer: View {
    let id: String
    let text: String
    @ObservedObject private var audio = MemoAudio.shared
    private var on: Bool { audio.reading == id }

    var body: some View {
        Button {
            if on { audio.stop() } else { audio.play(text, id: id) }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: on ? "stop.fill" : "play.fill").font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Theme.bg).frame(width: 30, height: 30).background(Theme.text, in: Circle())
                HStack(spacing: 2) {
                    ForEach(0..<20, id: \.self) { i in
                        Capsule().frame(width: 2.5, height: CGFloat(4 + (i * 7) % 11)).opacity(on ? 0.9 : 0.45)
                    }
                }
                Text("Voice memo · 0:\(String(format: "%02d", max(2, text.split(separator: " ").count * 10 / 26)))")
                    .font(.small).foregroundStyle(Theme.muted).monospacedDigit()
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(on ? "Stop voice memo" : "Play voice memo")
        .onDisappear { if on { audio.stop() } }
    }
}

/// Reads voice memos, and any answer with "Read aloud", with this phone's own voice. One thing at a time: starting
/// another stops the first.
@MainActor
final class MemoAudio: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    static let shared = MemoAudio()
    /// The message being read, if any.
    @Published private(set) var reading: String?
    private var current: AVSpeechUtterance?
    private let speaker = AVSpeechSynthesizer()

    func play(_ markdown: String, id: String) {
        stop()
        let text = Self.spoken(markdown)
        guard !text.isEmpty else { return }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        let words = AVSpeechUtterance(string: text)
        words.voice = Self.bestVoice(for: text)
        #if DEBUG
        NSLog("memo voice: %@", words.voice?.identifier ?? "none")
        #endif
        speaker.delegate = self
        current = words
        speaker.speak(words)
        reading = id
    }

    func stop() {
        if speaker.isSpeaking { speaker.stopSpeaking(at: .immediate) }
        if reading != nil { reading = nil; current = nil; release() }
    }

    /// Hands the sound back, so music that was paused for the reading can go on.
    private func release() { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }

    /// Markdown as it would be said (as in web/src/speech.ts): no signs, code named rather than spelled out, links by their words.
    static func spoken(_ text: String) -> String {
        let steps: [(String, String)] = [
            (#"```[\s\S]*?(```|$)"#, "\n(A block of code.)\n"),
            (#"(?m)^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$"#, ""),
            (#"!?\[([^\]]*)\]\([^)\s]*\)"#, "$1"),
            (#"https?://(?:www\.)?([^\s/)]+)\S*"#, "$1"),
            (#"(?m)^[ \t]*(?:[-*+]|#{1,6}|>+)[ \t]+"#, ""),
            (#"[*`~]+"#, ""),
            (#"[ \t]*\|[ \t]*"#, ", "),
        ]
        return steps.reduce(text) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The most natural voice installed on this phone for the language the text is written in. Asking for a voice by
    /// language alone gets the basic compact one even when an Enhanced or Premium voice is installed.
    static func bestVoice(for text: String) -> AVSpeechSynthesisVoice? {
        let preferred = Locale.preferredLanguages.first ?? "en-US"
        let detector = NLLanguageRecognizer()
        detector.processString(text)
        var language = String(preferred.prefix(while: { $0 != "-" }))
        // Short English text is easily taken for another language, so anything else has to be a confident guess.
        if let (found, sure) = detector.languageHypotheses(withMaximum: 1).first, found == .english || sure >= 0.6 { language = found.rawValue }
        let rank: (AVSpeechSynthesisVoiceQuality) -> Int = { $0 == .premium ? 3 : $0 == .enhanced ? 2 : 1 }
        let candidates = AVSpeechSynthesisVoice.speechVoices().filter {
            $0.language.hasPrefix(language) && !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice)
        }
        // Best quality first; between equals, the one for this phone's own region (en-US over en-IN, say).
        return candidates.max { a, b in
            (rank(a.quality), a.language == preferred ? 1 : 0) < (rank(b.quality), b.language == preferred ? 1 : 0)
        } ?? AVSpeechSynthesisVoice(language: preferred)
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let ended = ObjectIdentifier(utterance)
        // One that was replaced ends too; only the one being read now clears the button.
        Task { @MainActor in if let current = self.current, ObjectIdentifier(current) == ended { self.reading = nil; self.current = nil; self.release() } }
    }
}
