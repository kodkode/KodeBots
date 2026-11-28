import SwiftUI

/// Create a Bot, laid out as in the reference: its face, its name, its shape and colour, and "Create".
/// Its job, model and access are under "More options", with the Mac's suggestions to start from.
struct NewBotSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    /// Opens the group chat of a ready-made team just made.
    var createdTeam: ((String) -> Void)? = nil
    let created: (String) -> Void
    @State private var values = BotValues()
    @State private var making = ""
    @State private var importing = false
    @State private var color = botColors[0]
    @State private var shape = botShapes[0]
    @State private var template: Template?
    @State private var addRoutine = true
    @State private var busy = false
    @State private var ready = false
    @State private var more = false

    private var canCreate: Bool { !busy && !values.name.trimmingCharacters(in: .whitespaces).isEmpty && !values.model.isEmpty }

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: importing ? "Import a template" : "Create New Bot") { dismiss() }
            if importing {
                ImportTemplateView(providerId: values.providerId, model: values.model, back: { importing = false }) { id in dismiss(); created(id) }
            } else {
            ScrollView {
                VStack(spacing: 26) {
                    if createdTeam != nil {
                        Button("Import a template…") { importing = true }
                            .font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    AvatarPicker(color: color, shape: shape, name: $values.name) { c, s in if let c { color = c }; if let s { shape = s } }
                    Button { withAnimation(.snappy(duration: 0.22)) { more.toggle() } } label: {
                        HStack(spacing: 6) {
                            Text(more ? "Fewer options" : "More options").font(.system(.subheadline, weight: .medium))
                            Image(systemName: "chevron.down").font(.system(size: 11, weight: .semibold)).rotationEffect(.degrees(more ? 180 : 0))
                        }
                        .foregroundStyle(Theme.muted).padding(.vertical, 6).padding(.horizontal, 12).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if more { options }
                    if values.model.isEmpty, !more {
                        Text("Choose a model under More options.").font(.small).foregroundStyle(Theme.warn)
                    }
                }
                .padding(.horizontal, 28).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.interactively)
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !importing {
                Button(busy ? "Creating…" : "Create") { Task { await create() } }
                    .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(!canCreate)
                    .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 12)
                    .background(Theme.sheet)
            }
        }
        .onAppear(perform: start)
        .sheetStyle()
    }

    @ViewBuilder private var options: some View {
        VStack(alignment: .leading, spacing: 22) {
            BotFormFields(values: $values, showName: false)
            if let routine = template?.routine {
                ToggleRow(title: "Also add the routine “\(routine.name)”", hint: "You can change or remove it later in the Bot's profile.", isOn: addRoutine) { addRoutine = $0 }
                    .card(padding: 0)
            }
            if !model.templates.isEmpty {
                DetailSection(title: "Suggestions") {
                    VStack(spacing: 0) {
                        ForEach(Array(model.templates.enumerated()), id: \.element.id) { index, suggestion in
                            if index > 0 { Hairline() }
                            Button { choose(suggestion) } label: {
                                HStack(alignment: .top, spacing: 12) {
                                    AvatarView(color: botColors[(index * 3 + 3) % botColors.count], shape: botShapes[(index * 5 + 5) % botShapes.count], size: 38)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(suggestion.name).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
                                        Text(suggestion.job).font(.tiny).foregroundStyle(Theme.muted).lineLimit(2).multilineTextAlignment(.leading)
                                    }
                                    Spacer(minLength: 4)
                                    if template == suggestion { Image(systemName: "checkmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text) }
                                }
                                .padding(.horizontal, 14).padding(.vertical, 12).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .card(padding: 0)
                }
            }
            if createdTeam != nil, !model.teams.isEmpty {
                DetailSection(title: "Ready-made teams") {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("A few Bots that work together, with a group chat of their own. They use \(values.model.isEmpty ? "the model above" : values.model); change each one in its profile.")
                            .font(.tiny).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                        VStack(spacing: 0) {
                            ForEach(Array(model.teams.enumerated()), id: \.element.id) { index, team in
                                if index > 0 { Hairline() }
                                HStack(alignment: .center, spacing: 12) {
                                    HStack(spacing: -8) {
                                        ForEach(team.bots, id: \.name) { AvatarView(color: $0.color, shape: $0.shape, size: 26) }
                                    }
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(team.name).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
                                        Text("\(team.about) \(team.bots.map(\.name).joined(separator: ", ")).").font(.tiny).foregroundStyle(Theme.muted).lineLimit(3)
                                    }
                                    Spacer(minLength: 4)
                                    Button(making == team.name ? "Creating…" : "Create") { Task { await makeTeam(team) } }
                                        .font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.text)
                                        .padding(.horizontal, 12).padding(.vertical, 7).background(Theme.raised, in: Capsule())
                                        .disabled(!making.isEmpty || values.model.isEmpty)
                                }
                                .padding(.horizontal, 14).padding(.vertical, 12)
                            }
                        }
                        .card(padding: 0)
                    }
                }
            }
        }
    }

    private func makeTeam(_ team: Team) async {
        guard await Auth.confirm("Confirm creating the \(team.name).") else { return }
        struct Made: Decodable { let groupId: String }
        making = team.name; defer { making = "" }
        guard let made = await model.call("POST", "/teams", ["team": team.name, "provider_id": values.providerId, "model": values.model], as: Made.self) else { return }
        await model.refresh()
        dismiss()
        createdTeam?(made.groupId)
    }

    /// The same starting values as on the Mac: Claude when there is a key for it, else the first provider that has one.
    private func start() {
        guard !ready else { return }
        ready = true
        color = botColors[(model.bots.count + 7) % botColors.count]
        shape = botShapes[(model.bots.count * 3 + 1) % botShapes.count]
        let claude = model.providers.first { $0.id == "anthropic" && $0.hasKey }
        let first = claude ?? model.providers.first { $0.hasKey } ?? model.providers.first { $0.kind == "mock" } ?? model.providers.first
        values.providerId = first?.id ?? ""
        values.model = first?.kind == "anthropic" ? (model.claudeModels.first ?? "") : first?.kind == "mock" ? "mock" : ""
        // With no model to start from, the place to choose one must be in sight.
        if values.model.isEmpty { more = true }
    }

    private func choose(_ suggestion: Template) {
        if template == suggestion { template = nil; values.name = ""; values.job = ""; return }
        template = suggestion; values.name = suggestion.name; values.job = suggestion.job
    }

    private func create() async {
        // A new Bot starts with Auto Review on, and perhaps with web access: checked the same way as switching those on later.
        guard await Auth.confirm(values.network || values.browser ? "Confirm creating a Bot with web access." : "Confirm creating this Bot.") else { return }
        busy = true; defer { busy = false }
        let body = values.body.merging(["color": color, "shape": shape]) { $1 }
        guard let made = await model.call("POST", "/bots", body, as: Created.self) else { return }
        if let routine = template?.routine, addRoutine {
            var schedule: [String: Any] = ["type": routine.schedule.type]
            if let time = routine.schedule.time { schedule["time"] = time }
            if let minutes = routine.schedule.minutes { schedule["minutes"] = minutes }
            await model.call("POST", "/bots/\(made.id)/routines", ["name": routine.name, "prompt": routine.prompt, "kind": "schedule", "schedule": schedule])
        }
        dismiss()
        created(made.id)
    }
}

/// A Bot from a shared template, pasted in. Everything it brings is shown first, since its routines and skills become
/// instructions to a Bot; it starts with network and browser off and its routines paused, as on the Mac.
struct ImportTemplateView: View {
    struct Shared: Decodable {
        struct Routine: Decodable { let name: String; let prompt: String; let schedule: Schedule }
        struct Skill: Decodable { let name: String; let description: String; let body: String }
        let kodebots: String
        let name: String
        let job: String?
        let routines: [Routine]?
        let skills: [Skill]?
    }
    let providerId: String
    let model: String
    let back: () -> Void
    let created: (String) -> Void
    @EnvironmentObject private var model_: AppModel
    @State private var text = ""
    @State private var busy = false

    private var shared: Shared? {
        guard let data = text.data(using: .utf8), let t = try? JSONDecoder().decode(Shared.self, from: data), t.kodebots == "bot-template" else { return nil }
        return t
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Text("Paste a template someone shared. Check what it brings before you create it: its job and routines become instructions to the new Bot, and its skills are shared by all your Bots.")
                    .font(.small).foregroundStyle(Theme.muted)
                HStack {
                    Button("Paste") { text = UIPasteboard.general.string ?? "" }.buttonStyle(PillButtonStyle(kind: .outlined))
                    if !text.isEmpty { Button("Clear") { text = "" }.buttonStyle(PillButtonStyle(kind: .outlined)) }
                    Spacer()
                    Button("Back", action: back).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.muted)
                }
                if !text.isEmpty, shared == nil {
                    Text("That isn't a KodeBots Bot template.").font(.small).foregroundStyle(Theme.danger)
                }
                if let t = shared {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(t.name).font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                        Text(t.job?.isEmpty == false ? t.job! : "No job.").font(.small).foregroundStyle(Theme.text)
                        if let routines = t.routines, !routines.isEmpty {
                            Text("Routines (start paused)").font(.tiny.weight(.semibold)).foregroundStyle(Theme.muted)
                            ForEach(routines, id: \.name) { r in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(r.name) · \(r.schedule.type == "daily" ? "every day at \(r.schedule.time ?? "")" : "every \(r.schedule.minutes ?? 0) minutes")").font(.small.weight(.medium))
                                    Text(r.prompt).font(.tiny).foregroundStyle(Theme.muted)
                                }
                            }
                        }
                        if let skills = t.skills, !skills.isEmpty {
                            Text("Skills (shared by all your Bots; one with the same name as yours is skipped)").font(.tiny.weight(.semibold)).foregroundStyle(Theme.muted)
                            ForEach(skills, id: \.name) { k in
                                DisclosureGroup {
                                    Text(k.body).font(.system(.caption, design: .monospaced)).foregroundStyle(Theme.text).frame(maxWidth: .infinity, alignment: .leading)
                                } label: { Text("\(k.name) · \(k.description)").font(.small).foregroundStyle(Theme.text) }
                            }
                        }
                        Text("It starts with network and browser off, Auto Review on, and its routines paused. It uses \(model.isEmpty ? "the default model" : model).")
                            .font(.tiny).foregroundStyle(Theme.muted)
                    }
                    .padding(14).frame(maxWidth: .infinity, alignment: .leading).card(padding: 0)
                    Button(busy ? "Creating…" : "Create Bot") { Task { await make() } }
                        .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(busy || model.isEmpty)
                }
            }
            .padding(.horizontal, 24).padding(.vertical, 16)
        }
    }

    private func make() async {
        guard let data = text.data(using: .utf8), let template = try? JSONSerialization.jsonObject(with: data) else { return }
        guard await Auth.confirm("Confirm creating a Bot from this template.") else { return }
        struct Made: Decodable { let id: String }
        busy = true; defer { busy = false }
        guard let made = await model_.call("POST", "/bots/import", ["template": template, "provider_id": providerId, "model": model], as: Made.self) else { return }
        created(made.id)
    }
}
