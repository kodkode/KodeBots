import SwiftUI
import PhotosUI

/// The reference's own colours, sampled from its picker: black first, then ten vivid ones. The same list as the Mac's.
let botColors = ["#111111", "#94633d", "#ff2a3f", "#ff6a00", "#ff9800", "#00c96f", "#04bba8", "#1285ff", "#9359ff", "#ff309d", "#777777"]
let botShapes = BotShapes.names

/// The part of a Bot that the setup form edits.
struct BotValues: Equatable {
    var name = ""
    var job = ""
    var providerId = ""
    var model = ""
    var effort = "medium"
    var network = false
    var browser = false

    init() {}
    init(_ bot: Bot) {
        name = bot.name; job = bot.job; providerId = bot.providerId; model = bot.model; effort = bot.effort
        network = bot.network; browser = bot.browser
    }
    var body: [String: Any] {
        ["name": name.trimmingCharacters(in: .whitespacesAndNewlines), "job": job, "provider_id": providerId, "model": model,
         "effort": effort, "network": network, "browser": browser]
    }
}

/// A Bot's look, laid out as in the reference's "Create New Bot": a large face, the name in a grey pill,
/// the eight shapes in two rows of four, then the colours in two rows. Used when creating a Bot and when editing one.
struct AvatarPicker: View {
    let color: String
    let shape: String
    var picture: UIImage? = nil
    /// The name field under the face. Left out where the name is edited elsewhere.
    var name: Binding<String>? = nil
    let change: (_ color: String?, _ shape: String?) -> Void
    @Environment(\.onSheet) private var onSheet

    var body: some View {
        VStack(spacing: 28) {
            AvatarView(color: color, shape: shape, size: 148, picture: picture).padding(.top, 4)
            if let name {
                TextField("", text: name, prompt: Text("Name your Bot").foregroundStyle(Theme.faint)).multilineTextAlignment(.center)
                    .font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text).submitLabel(.done)
                    .padding(.vertical, 17).padding(.horizontal, 16)
                    .background(onSheet ? Theme.sheetField : Theme.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            VStack(spacing: 14) {
                // Thirteen shapes in rows of five, five and three, as in the reference's picker.
                ForEach(Array(stride(from: 0, to: botShapes.count, by: 5)), id: \.self) { start in
                    HStack(spacing: 8) {
                        ForEach(botShapes[start..<min(start + 5, botShapes.count)], id: \.self) { s in
                            Button { change(nil, s) } label: {
                                AvatarView(color: color, shape: s, size: 40, alive: false)
                                    .overlay { if shape == s && picture == nil { BotShape(name: s).stroke(Theme.trim.opacity(0.7), lineWidth: 2).scaleEffect(1.32) } }
                                    .frame(width: 54, height: 54).contentShape(Rectangle())
                            }
                            .accessibilityLabel("Shape: \(s)").accessibilityAddTraits(shape == s ? .isSelected : [])
                        }
                    }
                }
            }
            VStack(spacing: 8) {
                ForEach([Array(botColors.prefix(6)), Array(botColors.dropFirst(6))], id: \.self) { row in
                    HStack(spacing: 14) {
                        ForEach(row, id: \.self) { c in
                            Button { change(c, nil) } label: {
                                Circle().fill(Color(hex: c)).frame(width: 27, height: 27)
                                    .overlay { if c == "#111111" { Circle().strokeBorder(Theme.trim.opacity(0.5), lineWidth: 1) } }
                                    .overlay { if color.lowercased() == c { Circle().stroke(Theme.trim.opacity(0.7), lineWidth: 2).padding(-5) } }
                                    .frame(width: 40, height: 40).contentShape(Rectangle())
                            }
                            .accessibilityLabel("Colour \(c)").accessibilityAddTraits(color.lowercased() == c ? .isSelected : [])
                        }
                    }
                }
            }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity)
    }
}

/// Name, job, model and the two things a Bot may be allowed to reach. Shared by New Bot and Details.
struct BotFormFields: View {
    @EnvironmentObject private var model: AppModel
    @Binding var values: BotValues
    /// False where the name has its own field (the look picker on the Create sheet).
    var showName = true

    private var provider: Provider? { model.providers.first { $0.id == values.providerId } }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if showName {
                FormField(label: "Name") {
                    TextField("New Bot", text: $values.name).font(.callout).fieldBox()
                }
            }
            FormField(label: "Job") {
                TextField("One job: what this Bot is responsible for, where it should look, and what it must ask before doing.", text: $values.job, axis: .vertical)
                    .lineLimit(4...12).font(.callout).fieldBox()
            }
            HStack(alignment: .top, spacing: 12) {
                FormField(label: "Provider") {
                    Menu {
                        ForEach(model.providers) { p in
                            Button(p.name) {
                                values.providerId = p.id
                                values.model = p.kind == "anthropic" ? (model.claudeModels.first ?? "") : p.kind == "mock" ? "mock" : ""
                            }
                        }
                    } label: { pickerFace(provider?.name ?? "Choose") }
                }
                FormField(label: "Model") {
                    if provider?.kind == "anthropic" {
                        Menu {
                            ForEach(Array(Set(model.claudeModels + [values.model])).sorted().filter { !$0.isEmpty }, id: \.self) { m in Button(m) { values.model = m } }
                        } label: { pickerFace(values.model) }
                    } else {
                        TextField("Model name", text: $values.model).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .font(.callout).fieldBox().disabled(provider?.kind == "mock")
                    }
                }
            }
            if provider?.kind == "anthropic" {
                FormField(label: "Effort") {
                    Menu {
                        ForEach(["low", "medium", "high", "xhigh", "max"], id: \.self) { e in Button(e) { values.effort = e } }
                    } label: { pickerFace(values.effort) }
                }
            }
            if provider?.kind == "mock" {
                Text("This is a scripted example, not a model. Add a model key on your Mac under Settings → Models & keys, then choose that provider here.")
                    .font(.small).foregroundStyle(Theme.muted)
            }
            if let provider, provider.kind != "mock", !provider.hasKey, provider.id != "ollama" {
                Text("No API key saved for \(provider.name). Add one in KodeBots on the Mac, under Settings, Models & keys.")
                    .font(.small).foregroundStyle(Theme.warn)
                    .padding(.horizontal, 12).padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.warnBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            VStack(spacing: 0) {
                ToggleRow(title: "Web browser", hint: "Open public websites. You approve each site, separately for reading and for clicking or typing.",
                          isOn: values.browser) { values.browser = $0 }
                Hairline()
                ToggleRow(title: "Network access from the shell", hint: "Off: commands cannot reach the internet. On: they can download and upload.",
                          isOn: values.network) { values.network = $0 }
            }
            .card(padding: 0)
        }
    }

    private func pickerFace(_ text: String) -> some View {
        HStack(spacing: 6) {
            Text(text.isEmpty ? "Choose" : text).font(.callout).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 4)
            Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted)
        }
        .fieldBox()
    }
}

/// Everything about one Bot besides its conversation: its look, its switches, its setup, what it may use,
/// its routines, Pages, memory and standing permissions.
struct BotDetailsView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var nav: Nav
    let botId: String
    @State private var values = BotValues()
    @State private var label = ""
    @State private var sharing: SharedText?
    @State private var saving = false
    @State private var filled = false
    @State private var editingLook = false
    @FocusState private var labelFocused: Bool
    @State private var openSkill: String?
    @StateObject private var dialogs = BotDialogs()

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var extras: BotExtras { model.extras[botId] ?? BotExtras() }
    private static let ruleKinds = ["connector": "Use", "command": "Run", "site-read": "Read", "site-act": "Click and type on", "phone": "On your iPhone:", "image": "Create", "search": "Search"]

    var body: some View {
        ScrollViewReader { proxy in ScrollView {
            if let bot {
                VStack(alignment: .leading, spacing: 28) {
                    header(bot)
                    switches(bot)
                    routines(bot)
                    pages(bot)
                    setup(bot)
                    share(bot)
                    apps(bot)
                    memory
                    rules(bot)
                    skills
                    Button("Delete Bot") { dialogs.deleting = bot }
                        .font(.system(.callout, weight: .medium)).foregroundStyle(Theme.danger)
                        .frame(maxWidth: .infinity).padding(.vertical, 15).card(padding: 0)
                }
                .padding(.horizontal, 18).padding(.top, 4).padding(.bottom, 28)
            }
        }
        // iOS brings the field itself above the keyboard, but not the Save button under a note.
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
            withAnimation { proxy.scrollTo(NoteEditor.end, anchor: .bottom) }
        } }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bg)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .task {
            await model.reloadDetails(botId)
            // Only the first time: coming back from a routine or a Page must not throw away what was typed here.
            if !filled, let bot { values = BotValues(bot); label = bot.label; filled = true }
        }
        .sheet(isPresented: $editingLook) { if let bot { LookSheet(bot: bot).toasts() } }
        .onChange(of: bot?.name) { if let bot, values.name != bot.name { values.name = bot.name } }
        // After "New chat" the fresh conversation is one step back.
        .botDialogs(dialogs, onDeleted: { nav.home() }, onReset: { if nav.path.count > 1 { nav.path.removeLast() } })
    }

    /// The top of the profile: the Bot's face and name, then what you do most often as round buttons.
    private func header(_ bot: Bot) -> some View {
        VStack(spacing: 14) {
            Button { editingLook = true } label: {
                BotAvatar(bot: bot, size: 112).overlay(alignment: .bottomTrailing) { BotMark(bot: bot, large: true, showAttention: false) }
            }
            .buttonStyle(.plain).accessibilityLabel("Change how \(bot.name) looks")
            VStack(spacing: 4) {
                Text(bot.name).font(.system(.title2, weight: .semibold)).foregroundStyle(Theme.text).multilineTextAlignment(.center)
                let notes = [bot.primary ? "Primary Bot" : "", bot.label, bot.section, bot.hidden ? "Hidden" : ""].filter { !$0.isEmpty }
                if !notes.isEmpty { Text(notes.joined(separator: " · ")).font(.subheadline).foregroundStyle(Theme.muted) }
            }
            HStack(alignment: .top, spacing: 0) {
                Button { dialogs.resetting = bot } label: { QuickAction(symbol: "square.and.pencil", title: "New chat") }
                NavigationLink(value: Route.computer(bot.id)) { QuickAction(symbol: "display", title: "Computer") }
                NavigationLink(value: Route.library(bot.id)) { QuickAction(symbol: "square.stack", title: "Library") }
                Button { editingLook = true } label: { QuickAction(symbol: "paintbrush", title: "Look") }
                Menu { BotMenuItems(bot: bot, dialogs: dialogs) } label: { QuickAction(symbol: "ellipsis", title: "More") }
            }
            .buttonStyle(.plain).padding(.top, 8)
        }
        .frame(maxWidth: .infinity)
    }

    private func patch(_ bot: Bot, _ changes: [String: Any]) {
        Task { await model.call("PATCH", "/bots/\(bot.id)", changes, detailsOf: bot.id) }
    }
    /// Giving a Bot more reach is checked with Face ID; taking it away is not.
    private func guarded(_ reason: String, _ on: Bool, _ change: @escaping () async -> Void) {
        Task {
            if on, !(await Auth.confirm(reason)) { return }
            await change()
        }
    }

    private static let clock: DateFormatter = { let f = DateFormatter(); f.dateFormat = "HH:mm"; f.locale = Locale(identifier: "en_US_POSIX"); return f }()

    private func switches(_ bot: Bot) -> some View {
        VStack(spacing: 0) {
            ToggleRow(title: "Primary Bot", hint: "Your main point of contact. It offers to take things on and passes work to other Bots. One Bot at a time.",
                      isOn: bot.primary) { on in if on { Task { await model.call("POST", "/bots/\(bot.id)/primary", detailsOf: bot.id) } } }
            Hairline()
            if bot.primary {
                let checkin = extras.routines.first { $0.builtin == "checkin" }
                let time = checkin?.schedule?.time ?? "09:00"
                ToggleRow(title: "Daily check-in", hint: "\(bot.name) looks over what your other Bots did and what waits for you, and sends you a short note. It runs as a routine, so it counts toward your daily cap.",
                          isOn: checkin?.enabled == true) { on in
                    Task { await model.call("PUT", "/bots/\(bot.id)/checkin", ["enabled": on, "time": time], detailsOf: bot.id) }
                }
                if checkin?.enabled == true {
                    DatePicker("Check in at", selection: Binding(
                        get: { Self.clock.date(from: time) ?? .now },
                        set: { date in Task { await model.call("PUT", "/bots/\(bot.id)/checkin", ["enabled": true, "time": Self.clock.string(from: date)], detailsOf: bot.id) } }
                    ), displayedComponents: .hourAndMinute)
                    .font(.reading).foregroundStyle(Theme.text).padding(.horizontal, 16).padding(.vertical, 8)
                    CheckinWishes(saved: checkin?.wishes ?? "") { text in
                        await model.call("PUT", "/bots/\(bot.id)/checkin", ["enabled": true, "time": time, "wishes": text], detailsOf: bot.id) != nil
                    }
                }
                Hairline()
            }
            ToggleRow(title: "Notifications", hint: "Tell me when this Bot finishes or needs my OK: on the Mac while I'm in another window, and on phones with Notifications on.",
                      isOn: bot.notifications) { patch(bot, ["notifications": $0]) }
            Hairline()
            ToggleRow(title: "Auto Review", hint: "A model checks each action first: low-risk ones run without a card, the rest still ask. Off: every action asks.",
                      isOn: bot.autoReview) { on in
                guarded("Confirm letting \(bot.name) run low-risk actions without asking.", on) { await model.call("PATCH", "/bots/\(bot.id)", ["auto_review": on], detailsOf: bot.id) }
            }
        }
        .card(padding: 0)
    }

    private func share(_ bot: Bot) -> some View {
        DetailSection(title: "Share as a template") {
            VStack(alignment: .leading, spacing: 8) {
                Button { Task { if let text = await model.template(bot.id) { sharing = SharedText(text: text) } } } label: {
                    LinkRow(symbol: "square.and.arrow.up", title: "Share \(bot.name) as a template")
                }
                .buttonStyle(.plain).card(padding: 0)
                Text("Its name, job, look and scheduled routines, and the skills they name. Never its memory, chats, logins, connected apps or files.")
                    .font(.tiny).foregroundStyle(Theme.muted).padding(.horizontal, 4)
            }
        }
        .sheet(item: $sharing) { ActivityView(items: [$0.text]).presentationDetents([.medium, .large]) }
    }

    private func setup(_ bot: Bot) -> some View {
        let changed = values != BotValues(bot)
        return DetailSection(title: "Setup") {
            FormField(label: "Label") {
                // Saved when you leave the field, as on the Mac.
                TextField("A short tag shown next to the name, e.g. Daily", text: $label)
                    .font(.callout).fieldBox().submitLabel(.done).focused($labelFocused)
                    .onChange(of: labelFocused) {
                        let text = String(label.trimmingCharacters(in: .whitespaces).prefix(24))
                        if !labelFocused, text != bot.label { patch(bot, ["label": text]) }
                    }
            }
            BotFormFields(values: $values)
            if values.providerId != bot.providerId || values.model != bot.model {
                Text("Changing the model starts a new conversation. Memory carries over.").font(.small).foregroundStyle(Theme.muted)
            }
            HStack {
                Text("A Bot reads its job, memory and skills when a conversation starts. Changes apply from the next new chat.")
                    .font(.tiny).foregroundStyle(Theme.muted)
                Spacer(minLength: 12)
                Button(saving ? "Saving…" : "Save") {
                    let more = (values.network && !bot.network) || (values.browser && !bot.browser)
                    guarded("Confirm giving \(bot.name) more access.", more) {
                        saving = true
                        let saved = await model.call("PATCH", "/bots/\(bot.id)", values.body, detailsOf: bot.id) != nil
                        saving = false
                        // Not saved: what you changed stays in the form, to save again.
                        if saved, let now = model.bots.first(where: { $0.id == bot.id }) { values = BotValues(now) }
                    }
                }
                .buttonStyle(PillButtonStyle(kind: .primary))
                .disabled(!changed || saving || values.name.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .padding(.top, 2)
        }
    }

    private func apps(_ bot: Bot) -> some View {
        DetailSection(title: "Connected apps") {
            if model.connectors.isEmpty {
                Text("None added yet. Apps are connected in KodeBots on the Mac.").font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(model.connectors.enumerated()), id: \.element.id) { index, app in
                        if index > 0 { Hairline() }
                        let on = extras.connectorIds.contains(app.id)
                        ToggleRow(title: app.name, hint: app.description, isOn: on) { want in
                            guarded("Confirm letting \(bot.name) use \(app.name).", want) {
                                let ids = want ? extras.connectorIds + [app.id] : extras.connectorIds.filter { $0 != app.id }
                                await model.call("PUT", "/bots/\(bot.id)/connectors", ["ids": ids], detailsOf: bot.id)
                            }
                        }
                    }
                }
                .card(padding: 0)
            }
        }
    }

    private func routines(_ bot: Bot) -> some View {
        DetailSection(title: "Routines") {
            VStack(spacing: 0) {
                NavigationLink {
                    ZonePicker(selected: bot.timezone) { patch(bot, ["timezone": $0]) }
                } label: {
                    LinkRow(symbol: "globe", title: "Time zone", detail: bot.timezone.isEmpty ? "The Mac's" : bot.timezone.replacingOccurrences(of: "_", with: " "))
                }
                Hairline()
                ForEach(extras.routines) { routine in
                    NavigationLink(value: Route.routine(bot: botId, id: routine.id)) {
                        LinkRow(symbol: "clock", title: routine.name, detail: routine.enabled ? routine.scheduleText : routine.finished ? "finished" : "paused")
                    }
                    Hairline()
                }
                NavigationLink(value: Route.routine(bot: botId, id: nil)) { LinkRow(symbol: "plus", title: "New routine") }
            }
            .buttonStyle(.plain).card(padding: 0)
        }
    }

    private func pages(_ bot: Bot) -> some View {
        DetailSection(title: "Pages") {
            if extras.pages.isEmpty {
                Text("None yet. Ask \(bot.name) to write its result up as a Page.").font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(extras.pages.enumerated()), id: \.element.id) { index, page in
                        if index > 0 { Hairline() }
                        NavigationLink(value: Route.page(bot: botId, id: page.id)) {
                            LinkRow(symbol: "doc.text", title: page.title, detail: Date(timeIntervalSince1970: page.updated / 1000).formatted(.dateTime.day().month(.abbreviated)))
                        }
                    }
                }
                .buttonStyle(.plain).card(padding: 0)
            }
        }
    }

    private var memory: some View {
        DetailSection(title: "Memory") {
            if extras.memory.isEmpty {
                Text("Nothing saved yet. Ask the Bot to remember something, or add a note yourself.").font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            }
            VStack(spacing: 0) {
                ForEach(extras.memory) { note in
                    NoteRow(botId: botId, note: note)
                    Hairline()
                }
                NewNoteRow(botId: botId)
            }
            .card(padding: 0)
            Text("Changes apply from the next new chat.").font(.tiny).foregroundStyle(Theme.muted).padding(.leading, 4)
        }
    }

    private func rules(_ bot: Bot) -> some View {
        DetailSection(title: "Always allowed") {
            if extras.rules.isEmpty {
                Text("Nothing. Every command, site and app tool asks first\(bot.autoReview ? " unless Auto Review lets it through" : "").")
                    .font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(extras.rules.enumerated()), id: \.element.id) { index, rule in
                        if index > 0 { Hairline() }
                        line("\(Self.ruleKinds[rule.kind] ?? rule.kind) \(shown(rule))", mono: true, action: "Remove") { await model.call("DELETE", "/rules/\(rule.id)", detailsOf: botId) }
                    }
                }
                .card(padding: 0)
            }
        }
    }
    /// A connector rule is stored as "<connector id>:<tool>"; show the connector's name.
    private func shown(_ rule: Rule) -> String {
        if rule.kind == "phone" {
            let parts = rule.pattern.split(separator: ":").map(String.init), app = parts.first ?? ""
            return "\(parts.last == "change" ? "change" : "read") \(app == "location" ? "where it is" : app == "timer" ? "timers and alarms" : app == "home" ? "Apple Home accessories" : app)"
        }
        if rule.kind == "image" { return "pictures, without asking" }
        if rule.kind == "search" { return "the web, without asking" }
        guard rule.kind == "connector", let colon = rule.pattern.firstIndex(of: ":") else { return rule.pattern }
        let name = model.connectors.first { rule.pattern.hasPrefix($0.id + ":") }?.name ?? "?"
        return "\(name) · \(rule.pattern[rule.pattern.index(after: colon)...])"
    }

    private var skills: some View {
        DetailSection(title: "Skills", note: "shared by all Bots") {
            if model.skills.isEmpty {
                Text("None yet. Ask a Bot to save a procedure as a skill, then call it with @name.").font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(model.skills.enumerated()), id: \.element.id) { index, skill in
                        if index > 0 { Hairline() }
                        VStack(alignment: .leading, spacing: 8) {
                            Button { withAnimation(.snappy(duration: 0.18)) { openSkill = openSkill == skill.id ? nil : skill.id } } label: {
                                HStack(spacing: 8) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(skill.name).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
                                        if !skill.description.isEmpty { Text(skill.description).font(.tiny).foregroundStyle(Theme.muted).lineLimit(openSkill == skill.id ? nil : 1) }
                                    }
                                    Spacer(minLength: 8)
                                    Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.trim)
                                        .rotationEffect(.degrees(openSkill == skill.id ? 90 : 0))
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            if openSkill == skill.id {
                                Text(skill.body).font(.mono).foregroundStyle(Theme.text).textSelection(.enabled)
                                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                                    .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                Button("Delete skill") { Task { await model.call("DELETE", "/skills/\(skill.id)") } }.buttonStyle(PillButtonStyle(kind: .danger))
                            }
                        }
                        .padding(.horizontal, 14).padding(.vertical, 12)
                    }
                }
                .card(padding: 0)
            }
        }
    }

    private func line(_ text: String, mono: Bool = false, action: String, run: @escaping () async -> Void) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(text).font(mono ? .mono : .reading).foregroundStyle(Theme.text).frame(maxWidth: .infinity, alignment: .leading)
            Button(action) { Task { await run() } }.font(.small).foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
    }
}

/// One thing a Bot remembers. Edit turns the row into a field; the words leave it only once the Mac has them.
private struct NoteRow: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    let note: MemoryNote
    @State private var editing = false
    @State private var text = ""

    var body: some View {
        if editing {
            NoteEditor(text: $text, placeholder: "Note", unchanged: note.text, close: { editing = false }) {
                if await model.call("PATCH", "/memory/\(note.id)", ["text": $0], detailsOf: botId) != nil { editing = false }
            }
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 14) {
                Text(note.text).font(.reading).foregroundStyle(Theme.text)
                    .modifier(Reading(direction: note.text.readingDirection, fill: true))
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Edit") { text = note.text; editing = true }.accessibilityLabel("Edit note")
                Button("Forget") { Task { await model.call("DELETE", "/memory/\(note.id)", detailsOf: botId) } }.accessibilityLabel("Forget note")
            }
            .font(.small).foregroundStyle(Theme.muted)
            .padding(.horizontal, 14).padding(.vertical, 11)
        }
    }
}

/// The last row under Memory: a note you write yourself.
private struct NewNoteRow: View {
    @EnvironmentObject private var model: AppModel
    let botId: String
    @State private var open = false
    @State private var text = ""

    var body: some View {
        if open {
            NoteEditor(text: $text, placeholder: "Something this Bot should always know", close: { open = false; text = "" }) {
                if await model.call("POST", "/bots/\(botId)/memory", ["text": $0], detailsOf: botId) != nil { open = false; text = "" }
            }
        } else {
            Button { open = true } label: {
                HStack(spacing: 10) {
                    Image(systemName: "plus").font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.muted).frame(width: 20)
                    Text("Add a note").font(.reading).foregroundStyle(Theme.text)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 16).padding(.vertical, 15).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// The field a note is written in, with Save and Cancel under it.
private struct NoteEditor: View {
    static let end = "note-end"
    @Binding var text: String
    let placeholder: String
    var unchanged: String? = nil
    let close: () -> Void
    let save: (String) async -> Void
    @State private var saving = false
    @FocusState private var typing: Bool
    @Environment(\.layoutDirection) private var around

    var body: some View {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let length = words.utf16.count   // counted as the Mac counts
        VStack(alignment: .leading, spacing: 10) {
            TextField("", text: $text, prompt: Text(placeholder).foregroundStyle(Theme.faint), axis: .vertical)
                .lineLimit(2...10).font(.callout).foregroundStyle(Theme.text).focused($typing)
                // Hebrew is typed from the right, as in the message field.
                .multilineTextAlignment(text.readingDirection.map { $0 != around } == true ? .trailing : .leading)
                .fieldBox(inCard: true).disabled(saving).accessibilityLabel("Note")
            HStack(spacing: 8) {
                if length > 1000 {
                    Text("\(length) characters. A note holds up to 1000.").font(.tiny).foregroundStyle(Theme.warn).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                Button("Cancel", action: close).buttonStyle(PillButtonStyle()).disabled(saving)
                Button(saving ? "Saving…" : "Save") {
                    saving = true
                    Task { await save(words); saving = false }
                }
                .buttonStyle(PillButtonStyle(kind: .primary)).disabled(saving || words.isEmpty || length > 1000 || words == unchanged)
            }
        }
        .padding(12)
        // Where the screen scrolls to while this note is being typed.
        .overlay(alignment: .bottom) { if typing { Color.clear.frame(height: 1).id(Self.end) } }
        .onAppear { typing = true }
    }
}

/// One of the round buttons under the name on a Bot's profile.
struct QuickAction: View {
    let symbol: String
    let title: String
    var body: some View {
        VStack(spacing: 7) {
            Image(systemName: symbol).font(.system(size: 18, weight: .regular)).foregroundStyle(Theme.text)
                .frame(width: 54, height: 54).background(Theme.surface, in: Circle())
            Text(title).font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
        }
        .frame(maxWidth: .infinity).contentShape(Rectangle())
    }
}

/// Change how a Bot looks: the same face, name, shapes and colours as when it was created, and a picture if you like.
struct LookSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let bot: Bot
    @State private var name = ""
    @State private var photo: PhotosPickerItem?
    @State private var settingPicture = false

    /// The Bot as the Mac has it now: colour and shape change as you tap.
    private var current: Bot { model.bots.first { $0.id == bot.id } ?? bot }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: "Edit Bot") { dismiss() }
            ScrollView {
                VStack(spacing: 22) {
                    AvatarPicker(color: current.color, shape: current.shape, picture: model.pictures[AppModel.pictureKey(current)], name: $name) { color, shape in
                        Task { await model.call("PATCH", "/bots/\(bot.id)", color.map { ["color": $0] } ?? ["shape": shape ?? current.shape], detailsOf: bot.id) }
                    }
                    // A photo fills the Bot's shape. It is cut to a small square on the phone before it is sent.
                    PhotosPicker(selection: $photo, matching: .images) {
                        Label(settingPicture ? "Sending…" : current.avatar > 0 ? "Change picture" : "Use a picture", systemImage: "photo")
                            .font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
                            .padding(.horizontal, 16).padding(.vertical, 10).background(Theme.sheetField, in: Capsule())
                    }
                    .disabled(settingPicture)
                }
                .padding(.horizontal, 28).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button("Done") {
                let typed = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
                if !typed.isEmpty, typed != current.name { Task { await model.call("PATCH", "/bots/\(bot.id)", ["name": typed], detailsOf: bot.id) } }
                dismiss()
            }
            .buttonStyle(PillButtonStyle(kind: .primary, wide: true))
            .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 12).background(Theme.sheet)
        }
        .onAppear { name = bot.name }
        .task(id: AppModel.pictureKey(current)) { await model.loadPicture(current) }
        .onChange(of: photo) {
            guard let item = photo else { return }
            photo = nil
            settingPicture = true
            Task {
                defer { settingPicture = false }
                guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data), let jpeg = Media.avatarJPEG(image) else {
                    model.error = "That picture could not be read."
                    return
                }
                await model.setPicture(current, jpeg: jpeg)
            }
        }
        .sheetStyle()
    }
}

/// The time zone a Bot's daily routines follow: the Mac's, or any other, found by searching.
struct ZonePicker: View {
    let selected: String
    let choose: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var zones: [String] {
        let all = TimeZone.knownTimeZoneIdentifiers
        let q = query.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: " ", with: "_")
        return q.isEmpty ? all : all.filter { $0.lowercased().contains(q) }
    }

    var body: some View {
        List {
            if query.isEmpty { row("", "The Mac's time zone") }
            ForEach(zones, id: \.self) { row($0, $0.replacingOccurrences(of: "_", with: " ")) }
        }
        .listStyle(.plain)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "City or region")
        .navigationTitle("Time zone")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ zone: String, _ title: String) -> some View {
        Button {
            choose(zone)
            dismiss()
        } label: {
            HStack {
                Text(title).font(.reading).foregroundStyle(Theme.text)
                Spacer()
                if zone == selected { Image(systemName: "checkmark").foregroundStyle(Theme.text) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

struct SharedText: Identifiable { let id = UUID(); let text: String }

/// The iPhone's share sheet, for text such as a Bot template.
struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// What the daily check-in should mention or skip, in your own words. Saved when you leave the field, as on the Mac.
private struct CheckinWishes: View {
    let saved: String
    let save: (String) async -> Bool
    @State private var text = ""
    @FocusState private var typing: Bool

    var body: some View {
        FormField(label: "What to mention, skip, and how to sound") {
            TextField("Start with what needs me. Skip the newsletters.", text: $text, axis: .vertical)
                .lineLimit(2...6).font(.callout).fieldBox(inCard: true).focused($typing)
        }
        .padding(.horizontal, 16).padding(.bottom, 12)
        .onAppear { text = saved }
        // Changed on the Mac meanwhile: shown here, unless you are writing.
        .onChange(of: saved) { if !typing { text = saved } }
        // Not when the field goes away: it does so when the check-in is switched off, and saving switches it on.
        .onChange(of: typing) { if !typing { keep() } }
    }

    private func keep() {
        let wanted = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1000))
        // Not saved: your words stay in the field, to try again.
        if wanted != saved { Task { _ = await save(wanted) } }
    }
}
