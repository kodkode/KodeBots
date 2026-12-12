import SwiftUI
import AVFoundation

private let toolLabels: [String: String] = [
    "phone_calendar": "Used the iPhone's calendar", "phone_reminders": "Used the iPhone's reminders", "phone_contacts": "Looked in the iPhone's contacts",
    "phone_location": "Read where the iPhone is", "phone_timer": "Used a timer on the iPhone", "phone_home": "Used Apple Home", "connector_card": "Showed an app's card",
    "shell": "Ran a command", "read_file": "Read a file", "write_file": "Wrote a file", "list_dir": "Looked in a folder",
    "remember": "Saved to memory", "save_skill": "Saved a skill", "list_skills": "Listed skills", "read_skill": "Loaded a skill",
    "create_routine": "Created a routine", "browser_open": "Opened a page", "browser_read": "Read the page", "browser_click": "Clicked",
    "browser_type": "Typed", "browser_sign_in": "Signed in", "browser_key": "Pressed a key", "browser_back": "Went back",
    "connector_list_tools": "Checked a connector", "connector_call": "Used a connector", "message_bot": "Messaged a Bot",
    "page_save": "Wrote a Page", "page_read": "Read a Page",
    "ask_user": "Asked you", "suggest_routine": "Suggested a routine", "send_file": "Sent a file",
    "list_routines": "Looked at routines", "update_routine": "Changed a routine", "set_notifications": "Changed notifications",
]
private let decided: [String: String] = ["once": "Allowed", "always": "Always allowed", "deny": "Denied", "expired": "Expired", "stopped": "Stopped", "auto": "Auto-approved"]

/// How an answered approval reads; a draft of an outgoing message was sent or discarded, not allowed or denied.
private func decidedLabel(_ item: ChatItem) -> String {
    let status = item.status ?? ""
    if !item.draft.isEmpty {
        if status == "once" || status == "always" { return item.edited ? "Sent with your edits" : "Sent" }
        if status == "deny" { return "Discarded" }
    }
    return decided[status] ?? status
}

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
    @State private var attached: [Attachment] = []
    /// The message the next one answers, chosen with Reply in a message's menu.
    @State private var replyTo: ChatItem?
    @State private var uploading = 0
    @StateObject private var voice = VoiceSession()
    @StateObject private var dictation = Dictation()
    @State private var dictationBase = ""
    @State private var voiceOn = false
    @State private var callStarted = Date()
    /// A message opened to select part of its text.
    @State private var selecting: ChatItem?
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var dialogs = BotDialogs()
    @EnvironmentObject private var nav: Nav

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var items: [ChatItem] { model.items[botId] ?? [] }
    private var waitingOnCard: Bool { items.contains { ($0.kind == "approval" || $0.kind == "secure_form") && $0.status == "pending" } }

    private enum Row: Identifiable {
        case stamp(Double), entry(ChatEntry)
        var id: String { switch self { case .stamp(let ts): "stamp-\(ts)"; case .entry(let entry): entry.id } }
    }
    /// The conversation with a time stamp wherever more than half an hour passed, as on the Mac.
    private var rows: [Row] {
        var out: [Row] = [], last = 0.0
        for entry in withSteps(items) {
            if entry.first.ts - last > 30 * 60 * 1000 { out.append(.stamp(entry.first.ts)) }
            last = entry.last.ts
            out.append(.entry(entry))
        }
        return out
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
                        if items.isEmpty, let bot {
                            VStack(spacing: 10) {
                                BotAvatar(bot: bot, size: 72)
                                Text(bot.name).font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                                Text("Give \(bot.name) one job: what you want back, where to look, and when to check with you.")
                                    .font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                            }
                            .frame(maxWidth: .infinity).padding(.top, 90).padding(.horizontal, 30)
                        }
                        ForEach(rows) { row in
                            switch row {
                            case .stamp(let ts):
                                Text(stampText(ts)).font(.tiny).foregroundStyle(Theme.muted)
                                    .frame(maxWidth: .infinity).padding(.top, 10).padding(.bottom, 2)
                            case .entry(.item(let item)):
                                ItemRow(item: item, bot: bot).id(item.id)
                            case .entry(.steps(let steps)):
                                StepsRow(steps: steps, bot: bot).id("steps-" + steps[0].id)
                            }
                        }
                        if let text = model.streaming[botId], !text.isEmpty {
                            Bubble(mine: false) { MarkdownText(text, keep: false) }
                        } else if bot?.running == true, !waitingOnCard, let bot {
                            HStack(spacing: 8) {
                                BotAvatar(bot: bot, size: 22)
                                Text(model.activity[botId] ?? "Working").font(.small).foregroundStyle(Theme.muted)
                            }
                            .padding(.leading, 4).padding(.top, 2)
                        }
                        if let bot, bot.queued > 0 {
                            Text("\(bot.queued) message\(bot.queued == 1 ? "" : "s") waiting for \(bot.name) to finish")
                                .font(.tiny).foregroundStyle(Theme.muted).frame(maxWidth: .infinity)
                        }
                        Color.clear.frame(height: 1).id("end")
                    }
                    .padding(.horizontal, 16).padding(.vertical, 10)
                }
                .scrollDismissesKeyboard(.interactively)
                // Scrolling to the end is only asked for once the conversation is taller than the screen. Asked of a
                // short one, iOS keeps the request and pushes the whole conversation down when an alert next opens.
                .onScrollGeometryChange(for: Bool.self) { g in g.contentSize.height > g.containerSize.height - g.contentInsets.top - g.contentInsets.bottom } action: { _, now in
                    overflows = now
                    if now { proxy.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: items.last?.id) { if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                .onChange(of: model.streaming[botId]) { if overflows { proxy.scrollTo("end", anchor: .bottom) } }
                // Keep the latest in view when the keyboard comes up, whether for a message or for a sign-in form,
                // and when photos or files are added above the message field.
                .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                    if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
                }
                .onChange(of: "\(attached.count + uploading)-\(voiceOn)") {
                    // Also when voice chat opens or closes: its bar is taller than the message field.
                    Task { try? await Task.sleep(for: .milliseconds(150)); if overflows { withAnimation { proxy.scrollTo("end", anchor: .bottom) } } }
                }
                .task { await model.open(botId) }
            }
            // Anything put here from outside (a link, Siri, "Add to chat") lands in the message field.
            .onChange(of: draft) { Drafts.save(Drafts.key(bot: botId), draft) }
            .onReceive(NotificationCenter.default.publisher(for: Prefill.arrived)) { note in
                if note.userInfo?["botId"] as? String == botId, let text = note.userInfo?["text"] as? String { draft = text }
            }
            // Files that "Open in KodeBots" brought from the share sheet are attached here, ready to send.
            .onReceive(NotificationCenter.default.publisher(for: Handoffs.arrived)) { note in
                if note.userInfo?["botId"] as? String == botId { Task { await attachHandedOver() } }
            }
            .task { await attachHandedOver() }
            if voiceOn, let bot {
                VoiceBar(voice: voice, bot: bot) { hangUp() }
            } else {
            Composer(placeholder: "Ask \(bot?.name ?? "")", draft: $draft, running: bot?.running == true,
                     send: { text in
                         let going = attached, answering = replyTo
                         attached = []
                         replyTo = nil
                         Haptics.tap()
                         Task {
                             // If it did not go out, put the message back so nothing typed or attached is lost.
                             if !(await model.send(text, files: going.map(\.file.path), to: botId, replyTo: answering?.id)) {
                                 attached = going; replyTo = answering; if draft.isEmpty { draft = text }
                             }
                         }
                     },
                     stop: { Task { await model.stop(botId) } },
                     focused: { typing = $0 },
                     above: attached.isEmpty && uploading == 0 && replyTo == nil ? nil : AnyView(VStack(spacing: 6) {
                         if let replyTo { ReplyingBar(item: replyTo, botName: bot?.name ?? "") { self.replyTo = nil } }
                         if !attached.isEmpty || uploading > 0 { AttachmentStrip(attached: $attached, uploading: uploading) }
                     }),
                     leading: AnyView(AttachButton(room: 10 - attached.count - uploading) { name, data, thumb in await attach(name, data, thumb) }),
                     hasAttachments: !attached.isEmpty, busy: uploading > 0,
                     voice: { dictation.stop(); startVoice() },
                     dictate: { toggleDictation() }, dictating: dictation.on)
            }
        }
        .background(Theme.bg)
        .environment(\.mineTint, bot?.color)
        .environment(\.replyAction, { item in replyTo = item })
        .environment(\.selectAction, { item in selecting = item })
        .sheet(item: $selecting) { item in SelectTextSheet(text: item.text ?? "", botId: botId) }
        // Siri or a shortcut opened this chat to talk or dictate: start once the chat is on screen.
        .onReceive(Launch.shared.$action) { action in
            guard let action, Launch.shared.botId(of: action) == botId else { return }
            Launch.shared.action = nil
            Task {
                try? await Task.sleep(for: .milliseconds(450))
                switch action {
                case .voice: if !voiceOn { dictation.stop(); startVoice() }
                case .dictate: if !voiceOn, !dictation.on { toggleDictation() }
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
        // Voice chat follows the conversation: when the Bot has answered, the answer is read aloud.
        .onChange(of: voicePulse) { if voiceOn { voice.advance(running: bot?.running == true, items: items, writing: model.streaming[botId] ?? "", waitingOnCard: waitingOnCard) } }
        .onChange(of: dictation.problem) { if let problem = dictation.problem { model.error = problem; dictation.problem = nil } }
        .onChange(of: voice.problem) { if let problem = voice.problem { model.error = problem; voice.problem = nil; hangUp() } }
        // Leaving the app ends voice chat. A Face ID prompt or a glance at Control Centre does not.
        .onChange(of: scenePhase) { if scenePhase == .background { hangUp() } }
        .onDisappear { hangUp(); dictation.stop() }
    }
}

extension ChatView {
    /// Everything voice chat reacts to, as one value.
    fileprivate var voicePulse: String { "\(voice.phase)-\(bot?.running == true)-\(items.count)-\(items.last?.id ?? "")-\(waitingOnCard)-\(model.streaming[botId]?.utf16.count ?? 0)" }

    fileprivate func startVoice() {
        voice.send = { text in await model.send(text, to: botId, spoken: true) }
        voice.currentItems = { model.items[botId] ?? [] }
        voice.speech = { text in await model.speech(text) }
        voice.warm = { await model.warmSpeech(listen: true) }
        voice.transcribe = { wav, hint in await model.transcribe(wav, hint: hint) }
        voiceOn = true
        callStarted = Date()
        Task { await voice.start() }
    }

    /// The microphone in the message field: what you say is written into the field, for you to read and send.
    fileprivate func toggleDictation() {
        if dictation.on { dictation.stop(); return }
        dictationBase = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        dictation.heard = { text in draft = dictationBase.isEmpty ? text : dictationBase + " " + text }
        Task { await dictation.start() }
    }

    fileprivate func hangUp() {
        guard voiceOn else { return }
        voice.stop()
        voiceOn = false
        // The call becomes a card in the chat: how long it was and what was said. Nothing is added if nothing was.
        let started = callStarted
        Task { await model.endCall(botId, started: started) }
    }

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
        if let file = await model.attach(botId, name: name, data: data) { attached.append(Attachment(file: file, thumb: thumb)) }
    }
}

/// The message field, as in the reference: a round "+" floating at the left, then a white pill that floats on a
/// faint shadow. Inside its right end: a grey microphone that writes what you say into the field, and a black
/// button that is voice chat while the field is empty, Send once there is something to send, and Stop while
/// the Bot works.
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
    /// Starts voice chat. Offered while there is nothing to send.
    var voice: (() -> Void)? = nil
    /// Starts or stops dictation into the field.
    var dictate: (() -> Void)? = nil
    var dictating = false
    @FocusState private var typing: Bool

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
                        .padding(.leading, 18).padding(.trailing, 4).padding(.vertical, 14)
                    if let dictate, dictating || !ready || text.isEmpty {
                        Button(action: dictate) {
                            Image(systemName: dictating ? "stop.fill" : "mic.fill").font(.system(size: dictating ? 12 : 15, weight: .medium))
                                .foregroundStyle(dictating ? Theme.onSolid : Theme.muted)
                                .frame(width: 34, height: 34).background(dictating ? Theme.danger : Theme.raised, in: Circle())
                                .frame(width: 40, height: 50).contentShape(Rectangle())
                        }
                        .accessibilityLabel(dictating ? "Stop dictation" : "Start dictation")
                    }
                    Group {
                        if running && !ready {
                            Button(action: stop) { face("stop.fill") }.accessibilityLabel("Stop")
                        } else if ready {
                            Button { draft = ""; send(text) } label: { face("arrow.up") }.accessibilityLabel("Send")
                        } else if !busy, !dictating, let voice {
                            Button(action: voice) { face("waveform") }.accessibilityLabel("Start voice chat")
                        }
                    }
                    .padding(.trailing, 6)
                }
            }
            .frame(minHeight: 50)
            .background(RoundedRectangle(cornerRadius: 25, style: .continuous).fill(Theme.float).floatShadow())
        }
        .padding(.horizontal, 14).padding(.top, 8).padding(.bottom, 8)
        .background(Theme.bg)
        .onChange(of: typing) { focused(typing) }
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
    var body: some View {
        // In light mode, in a Bot's own chat, yours is in that Bot's colour, as on the Mac.
        let colored = mine && scheme == .light ? tint : nil
        content
            .font(.reading)
            .foregroundStyle(colored.map { Theme.on(hex: $0) } ?? (mine ? Theme.onBubbleUser : Theme.text))
            .padding(.horizontal, 16).padding(.vertical, 11)
            .background(colored.map { Color(hex: $0) } ?? (mine ? Theme.bubbleUser : Theme.bubble), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 22, style: .continuous))
            .contextMenu {
                if let item {
                    Menu {
                        ForEach(reactions, id: \.self) { emoji in
                            Button { react(item, item.reaction == emoji ? nil : emoji) } label: { Text(item.reaction == emoji ? "\(emoji)  ✓" : emoji) }
                        }
                    } label: { Label("React", systemImage: "face.smiling") }
                    if let reply { Button { reply(item) } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") } }
                    if let text = item.text, !text.isEmpty {
                        Button { UIPasteboard.general.string = text } label: { Label("Copy", systemImage: "doc.on.doc") }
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
                }
            } else {
                // Work that started without you: a routine, a webhook, or another Bot asking.
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.origin == "bot" ? "From \(item.from ?? "a Bot")" : "\(item.origin == "webhook" ? "Webhook" : "Routine") · \(item.routineName ?? "")")
                        .font(.tiny).foregroundStyle(Theme.muted)
                    Text(item.text ?? "").font(.reading).foregroundStyle(Theme.text)
                }
                .padding(.horizontal, 13).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.trim.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
            }
        case "assistant":
            Bubble(mine: false, item: item) {
                VStack(alignment: .leading, spacing: 8) {
                    if item.voice { MemoPlayer(text: item.text ?? "") }
                    MarkdownText(item.text ?? "")
                }
            }
            if !item.pics.isEmpty { PictureStrip(paths: item.pics) }
            if !item.links.isEmpty { LinkStrip(links: item.links, botId: item.botId) }
        case "handoff":
            Bubble(mine: false, item: item) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(item.to.map { "Sent to \($0)" } ?? item.from.map { "Answer from \($0)" } ?? "Bot message").font(.caption2).foregroundStyle(Theme.muted)
                    Text(item.text ?? "")
                }
            }
        case "thinking":
            TraceRow(label: "Thought", detail: nil, failed: false, body: item.text, cut: false)
        case "tool":
            TraceRow(label: item.status == "running" ? "Working" : item.status == "error" ? "Did not finish" : (toolLabels[item.tool ?? ""] ?? item.tool ?? ""),
                     detail: item.summary, failed: item.status == "error", body: item.output, cut: item.outputTruncated)
            if !item.pics.isEmpty { PictureStrip(paths: item.pics) }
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
        case "error":
            Text(item.text ?? "").font(.reading).foregroundStyle(Theme.danger)
                .padding(.horizontal, 16).padding(.vertical, 11).frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.danger.opacity(0.09), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        default:
            EmptyView()
        }
    }
}

struct ApprovalCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem

    var body: some View {
        let title = item.title ?? toolLabels[item.tool ?? ""] ?? item.tool ?? ""   // older cards have no title of their own
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.origin == "chat" ? "Needs your OK" : "Needs your OK · started without you").font(.tiny).foregroundStyle(Theme.muted)
                Text(title.prefix(1).uppercased() + title.dropFirst()).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
            }
            if let summary = item.summary, !summary.isEmpty {
                Text(summary).font(.mono).foregroundStyle(Theme.text).lineLimit(8)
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
                Button("Allow once") { Task { await model.decide(item.id, allow: true) } }.buttonStyle(PillButtonStyle(kind: .primary))
                Button("Deny") { Task { await model.decide(item.id, allow: false) } }.buttonStyle(PillButtonStyle())
            }
            .padding(.top, 2)
            Text(item.canAlways ? "To always allow this, answer on the Mac." : "This one asks every time.").font(.tiny).foregroundStyle(Theme.faint)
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
                let pics = steps.flatMap { $0.kind == "tool" ? $0.pics : [] }
                if !pics.isEmpty { PictureStrip(paths: pics) }
            }
        }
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

/// A voice memo from a Bot: tap to hear its words in the Mac's natural voice (made on the Mac, nothing stored),
/// or in the phone's own voice when the Mac cannot make it.
struct MemoPlayer: View {
    let text: String
    @EnvironmentObject private var model: AppModel
    @StateObject private var audio = MemoAudio()

    var body: some View {
        Button {
            if audio.state == .idle { Task { await audio.play(text, model: model) } } else { audio.stop() }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: audio.state == .idle ? "play.fill" : "stop.fill").font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Theme.bg).frame(width: 30, height: 30).background(Theme.text, in: Circle())
                HStack(spacing: 2) {
                    ForEach(0..<20, id: \.self) { i in
                        Capsule().frame(width: 2.5, height: CGFloat(4 + (i * 7) % 11)).opacity(audio.state == .playing ? 0.9 : 0.45)
                    }
                }
                Text(audio.state == .loading ? "…" : "Voice memo · 0:\(String(format: "%02d", max(2, text.split(separator: " ").count * 10 / 26)))")
                    .font(.small).foregroundStyle(Theme.muted).monospacedDigit()
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(audio.state == .idle ? "Play voice memo" : "Stop voice memo")
        .onDisappear { audio.stop() }
        // The Mac's voice takes a while to load the first time, so it starts loading as soon as a memo is on screen.
        .task { await model.warmSpeech() }
    }
}

@MainActor
final class MemoAudio: NSObject, ObservableObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    enum State { case idle, loading, playing }
    @Published var state = State.idle
    private var player: AVAudioPlayer?
    private let speaker = AVSpeechSynthesizer()

    func play(_ text: String, model: AppModel) async {
        state = .loading
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        if let data = await model.speech(text), let player = try? AVAudioPlayer(data: data) {
            guard state == .loading else { return }
            player.delegate = self
            self.player = player
            player.play()
        } else {
            guard state == .loading else { return }
            speaker.delegate = self
            speaker.speak(AVSpeechUtterance(string: text))
        }
        state = .playing
    }

    func stop() {
        player?.stop(); player = nil
        if speaker.isSpeaking { speaker.stopSpeaking(at: .immediate) }
        state = .idle
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.state = .idle }
    }
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.state = .idle }
    }
}
