import SwiftUI
import PhotosUI

let botColors = ["#8a6a3c", "#d5534a", "#e07f2e", "#e3a637", "#6fc16d", "#6cb3a4", "#5f8df0", "#8b5cf6", "#de5598", "#777777"]
let botShapes = ["circle", "blob", "square", "pill", "triangle", "hex", "cloud", "drop"]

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

/// Big face, colour row, shape row: the same picker when creating a Bot and when changing one.
struct AvatarPicker: View {
    let color: String
    let shape: String
    var picture: UIImage? = nil
    let change: (_ color: String?, _ shape: String?) -> Void

    var body: some View {
        VStack(spacing: 16) {
            AvatarView(color: color, shape: shape, size: 92, picture: picture)
            HStack(spacing: 0) {
                ForEach(botColors, id: \.self) { c in
                    Button { change(c, nil) } label: {
                        Circle().fill(Color(hex: c)).frame(width: 24, height: 24)
                            .overlay(Circle().strokeBorder(Theme.text, lineWidth: color.lowercased() == c ? 2 : 0).padding(-4))
                            .frame(maxWidth: .infinity, minHeight: 40)
                    }
                    .accessibilityLabel("Colour \(c)")
                }
            }
            HStack(spacing: 0) {
                ForEach(botShapes, id: \.self) { s in
                    Button { change(nil, s) } label: {
                        AvatarView(color: color, shape: s, size: 28)
                            .padding(6)
                            .background(shape == s ? Theme.raised : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .accessibilityLabel("Shape: \(s)")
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

    private var provider: Provider? { model.providers.first { $0.id == values.providerId } }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            FormField(label: "Name") {
                TextField("New Bot", text: $values.name).font(.callout).fieldBox()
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
    @State private var saving = false
    @State private var filled = false
    @State private var photo: PhotosPickerItem?
    @State private var settingPicture = false
    @FocusState private var labelFocused: Bool
    @State private var openSkill: String?
    @StateObject private var dialogs = BotDialogs()

    private var bot: Bot? { model.bots.first { $0.id == botId } }
    private var extras: BotExtras { model.extras[botId] ?? BotExtras() }
    private static let ruleKinds = ["connector": "Use", "command": "Run", "site-read": "Read", "site-act": "Click and type on"]

    var body: some View {
        ScrollView {
            if let bot {
                VStack(alignment: .leading, spacing: 28) {
                    look(bot)
                    switches(bot)
                    setup(bot)
                    NavigationLink(value: Route.computer(bot.id)) { LinkRow(symbol: "desktopcomputer", title: "Computer", detail: "browser and files") }
                        .buttonStyle(RowButtonStyle()).card(padding: 0)
                    apps(bot)
                    routines
                    pages(bot)
                    memory
                    rules(bot)
                    skills
                    footer(bot)
                }
                .padding(16).padding(.bottom, 24)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bg)
        .navigationTitle("Details")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .task {
            await model.reloadDetails(botId)
            // Only the first time: coming back from a routine or a Page must not throw away what was typed here.
            if !filled, let bot { values = BotValues(bot); label = bot.label; filled = true }
        }
        .botDialogs(dialogs) { nav.home() }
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

    private func look(_ bot: Bot) -> some View {
        VStack(spacing: 18) {
            AvatarPicker(color: bot.color, shape: bot.shape, picture: model.pictures[AppModel.pictureKey(bot)]) { color, shape in
                patch(bot, color.map { ["color": $0] } ?? ["shape": shape ?? bot.shape])
            }
            .task(id: AppModel.pictureKey(bot)) { await model.loadPicture(bot) }
            // A photo fills the Bot's shape. It is cut to a small square on the phone before it is sent.
            PhotosPicker(selection: $photo, matching: .images) {
                Text(settingPicture ? "Sending…" : bot.avatar > 0 ? "Change picture" : "Choose a picture").font(.system(.footnote, weight: .medium))
                    .foregroundStyle(Theme.text).padding(.horizontal, 14).padding(.vertical, 8)
                    .overlay(Capsule().strokeBorder(Theme.line))
            }
            .disabled(settingPicture)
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
                    await model.setPicture(bot, jpeg: jpeg)
                }
            }
            FormField(label: "Label") {
                // Saved when you leave the field, as on the Mac.
                TextField("A short tag shown next to the name, e.g. Daily", text: $label)
                    .font(.callout).fieldBox().submitLabel(.done).focused($labelFocused)
                    .onChange(of: labelFocused) {
                        let text = String(label.trimmingCharacters(in: .whitespaces).prefix(24))
                        if !labelFocused, text != bot.label { patch(bot, ["label": text]) }
                    }
            }
        }
    }

    private func switches(_ bot: Bot) -> some View {
        VStack(spacing: 0) {
            ToggleRow(title: "Primary Bot", hint: "Your main point of contact. It offers to take things on and passes work to other Bots. One Bot at a time.",
                      isOn: bot.primary) { on in if on { Task { await model.call("POST", "/bots/\(bot.id)/primary", detailsOf: bot.id) } } }
            Hairline()
            ToggleRow(title: "Notifications", hint: "On the Mac: tell me when this Bot finishes or needs my OK while I'm in another window.",
                      isOn: bot.notifications) { patch(bot, ["notifications": $0]) }
            Hairline()
            ToggleRow(title: "Auto Review", hint: "A model checks each action first: low-risk ones run without a card, the rest still ask. Off: every action asks.",
                      isOn: bot.autoReview) { on in
                guarded("Confirm letting \(bot.name) run low-risk actions without asking.", on) { await model.call("PATCH", "/bots/\(bot.id)", ["auto_review": on], detailsOf: bot.id) }
            }
        }
        .card(padding: 0)
    }

    private func setup(_ bot: Bot) -> some View {
        let changed = values != BotValues(bot)
        return DetailSection(title: "Setup") {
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
                        await model.call("PATCH", "/bots/\(bot.id)", values.body, detailsOf: bot.id)
                        saving = false
                        if let now = model.bots.first(where: { $0.id == bot.id }) { values = BotValues(now) }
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

    private var routines: some View {
        DetailSection(title: "Routines") {
            VStack(spacing: 0) {
                ForEach(extras.routines) { routine in
                    NavigationLink(value: Route.routine(bot: botId, id: routine.id)) {
                        LinkRow(symbol: "clock", title: routine.name, detail: routine.enabled ? routine.scheduleText : "paused")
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
                Text("Nothing saved yet. Ask the Bot to remember something.").font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(extras.memory.enumerated()), id: \.element.id) { index, note in
                        if index > 0 { Hairline() }
                        line(note.text, action: "Forget") { await model.call("DELETE", "/memory/\(note.id)", detailsOf: botId) }
                    }
                }
                .card(padding: 0)
            }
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
                                    Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.faint)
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

    private func footer(_ bot: Bot) -> some View {
        HStack(spacing: 8) {
            Button("Duplicate") { Task { await model.duplicate(bot) } }.buttonStyle(PillButtonStyle())
            Button(bot.hidden ? "Show in list" : "Hide") { patch(bot, ["hidden": !bot.hidden]) }.buttonStyle(PillButtonStyle())
            Button("Delete Bot") { dialogs.deleting = bot }.buttonStyle(PillButtonStyle(kind: .danger))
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
