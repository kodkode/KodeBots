import SwiftUI

/// Create a Bot, laid out as in the reference: its face, its name, its shape and colour, and "Create".
/// Its job, model and access are under "More options", with the Mac's suggestions to start from.
struct NewBotSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let created: (String) -> Void
    @State private var values = BotValues()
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
            SheetHeader(title: "Create New Bot") { dismiss() }
            ScrollView {
                VStack(spacing: 26) {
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
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Button(busy ? "Creating…" : "Create") { Task { await create() } }
                .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(!canCreate)
                .padding(.horizontal, 24).padding(.top, 10).padding(.bottom, 12)
                .background(Theme.sheet)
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
        }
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
