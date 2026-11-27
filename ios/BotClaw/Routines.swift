import SwiftUI
import UIKit

/// One routine, laid out as on the Mac: Active switch, Delete and Test run, then its name, its instruction,
/// when it runs and its run history. With no routine given, the form makes a new one.
struct RoutineView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let botId: String
    let routineId: String?

    private enum When: String, CaseIterable { case daily = "Every day at", interval = "Every N minutes", webhook = "When a webhook is called" }
    @State private var name = ""
    @State private var prompt = ""
    @State private var when = When.daily
    @State private var time = RoutineView.clock("08:00")
    @State private var minutes = 60
    @State private var loaded = false
    @State private var hookKey: String?
    @State private var confirmDelete = false
    @State private var busy = false

    private var routine: Routine? { model.extras[botId]?.routines.first { $0.id == routineId } }
    private var ready: Bool { !name.trimmingCharacters(in: .whitespaces).isEmpty && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && minutes >= 5 }
    private var schedule: [String: Any] { when == .daily ? ["type": "daily", "time": Self.text(time)] : ["type": "interval", "minutes": minutes] }
    private var changed: Bool {
        guard let routine else { return true }
        return name != routine.name || prompt != routine.prompt
            || (routine.kind == "schedule" && (when != Self.when(of: routine) || Self.text(time) != (routine.schedule?.time ?? "08:00") || minutes != (routine.schedule?.minutes ?? 60)))
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if let routine { controls(routine) }
                FormField(label: "Name") { TextField("Daily review", text: $name).font(.callout).fieldBox() }
                FormField(label: "Instruction") {
                    TextField("What the Bot should do each time. Write it to stand alone.", text: $prompt, axis: .vertical).lineLimit(6...16).font(.callout).fieldBox()
                }
                FormField(label: "When to run") { timing }
                if let hookKey { keyCard(hookKey) } else {
                    Button(busy ? "Saving…" : routine == nil ? "Create routine" : "Save") { Task { await save() } }
                        .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(!ready || !changed || busy)
                }
                if let routine { history(routine) }
            }
            .padding(16).padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.bg)
        .navigationTitle(routineId == nil ? "New routine" : "Routine")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .task {
            if model.extras[botId] == nil { await model.reloadDetails(botId) }
            fill()
        }
    }

    private func controls(_ routine: Routine) -> some View {
        VStack(spacing: 0) {
            ToggleRow(title: routine.enabled ? "Active" : "Paused", isOn: routine.enabled) { on in
                Task { await model.call("PATCH", "/routines/\(routine.id)", ["enabled": on], detailsOf: botId) }
            }
            Hairline()
            HStack(spacing: 8) {
                Button("Test run") { Task { await model.call("POST", "/routines/\(routine.id)/run", detailsOf: botId) } }.buttonStyle(PillButtonStyle(kind: .primary))
                Button("Delete") { confirmDelete = true }.buttonStyle(PillButtonStyle(kind: .danger))
                    .confirmationDialog("Delete the routine “\(routine.name)”?", isPresented: $confirmDelete, titleVisibility: .visible) {
                        Button("Delete routine", role: .destructive) {
                            Task { await model.call("DELETE", "/routines/\(routine.id)", detailsOf: botId); dismiss() }
                        }
                    }
                Spacer()
            }
            .padding(.horizontal, 14).padding(.vertical, 11)
        }
        .card(padding: 0)
    }

    @ViewBuilder private var timing: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let routine, routine.kind == "webhook" {
                Text("When its webhook is called. On the Mac, POST to \(routine.hookUrl ?? "its address") with the routine's key as a Bearer token.")
                    .font(.small).foregroundStyle(Theme.muted)
            } else {
                Menu {
                    ForEach(When.allCases.filter { $0 != .webhook || routine == nil }, id: \.self) { choice in Button(choice.rawValue) { when = choice } }
                } label: {
                    HStack {
                        Text(when.rawValue).font(.callout).foregroundStyle(Theme.text)
                        Spacer()
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted)
                    }
                    .fieldBox()
                }
                if when == .daily {
                    DatePicker("Time", selection: $time, displayedComponents: .hourAndMinute).font(.reading).foregroundStyle(Theme.text)
                } else if when == .interval {
                    Stepper(value: $minutes, in: 5...10080, step: minutes < 60 ? 5 : 30) {
                        Text(minutes % 60 == 0 ? "Every \(minutes / 60) hour\(minutes == 60 ? "" : "s")" : "Every \(minutes) minutes").font(.reading).foregroundStyle(Theme.text)
                    }
                } else {
                    Text("You get a secret key once, after creating it. A script on the Mac calls the webhook with that key.").font(.small).foregroundStyle(Theme.muted)
                }
            }
            if let routine, routine.enabled, let next = routine.nextRun {
                Text("Next run \(Date(timeIntervalSince1970: next / 1000).formatted(.dateTime.day().month(.abbreviated).hour().minute()))").font(.tiny).foregroundStyle(Theme.muted)
            }
        }
        .card()
    }

    /// The webhook's key is shown once, here. The Mac never sends it again.
    private func keyCard(_ key: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Key for this webhook, shown only once").font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.warn)
            Text(key).font(.mono).foregroundStyle(Theme.text).textSelection(.enabled)
            HStack(spacing: 8) {
                Button("Copy") { UIPasteboard.general.string = key }.buttonStyle(PillButtonStyle())
                Button("Done") { dismiss() }.buttonStyle(PillButtonStyle(kind: .primary))
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.warnBg, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func history(_ routine: Routine) -> some View {
        DetailSection(title: "Run history") {
            if routine.runs.isEmpty {
                Text("No runs yet").font(.small).foregroundStyle(Theme.muted).padding(.leading, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(routine.runs.enumerated()), id: \.offset) { index, run in
                        if index > 0 { Hairline() }
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 8) {
                                Text(run.status).font(.system(.caption, weight: .semibold))
                                    .foregroundStyle(run.status == "done" ? Theme.ok : run.status == "error" ? Theme.danger : Theme.muted)
                                Text(Date(timeIntervalSince1970: run.ts / 1000).formatted(.dateTime.day().month(.abbreviated).hour().minute())).font(.tiny).foregroundStyle(Theme.muted)
                                Spacer(minLength: 8)
                                if let cost = run.cost { Text(dollars(cost)).font(.tiny).monospacedDigit().foregroundStyle(Theme.muted) }
                            }
                            if let summary = run.summary, !summary.isEmpty { Text(summary).font(.small).foregroundStyle(Theme.text).lineLimit(2) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14).padding(.vertical, 10)
                    }
                }
                .card(padding: 0)
            }
        }
    }

    private func fill() {
        guard !loaded, let routine else { loaded = true; return }
        loaded = true
        name = routine.name; prompt = routine.prompt; when = Self.when(of: routine)
        time = Self.clock(routine.schedule?.time ?? "08:00"); minutes = routine.schedule?.minutes ?? 60
    }

    private func save() async {
        busy = true; defer { busy = false }
        let fields: [String: Any] = ["name": name.trimmingCharacters(in: .whitespaces), "prompt": prompt.trimmingCharacters(in: .whitespacesAndNewlines)]
        if let routine {
            let body = routine.kind == "schedule" ? fields.merging(["schedule": schedule]) { $1 } : fields
            await model.call("PATCH", "/routines/\(routine.id)", body, detailsOf: botId)
        } else {
            let body = fields.merging(when == .webhook ? ["kind": "webhook"] : ["kind": "schedule", "schedule": schedule]) { $1 }
            guard let made = await model.call("POST", "/bots/\(botId)/routines", body, as: Created.self, detailsOf: botId) else { return }
            if let key = made.hookKey { hookKey = key } else { dismiss() }
        }
    }

    private static func when(of routine: Routine) -> When { routine.kind == "webhook" ? .webhook : routine.schedule?.type == "daily" ? .daily : .interval }
    /// "08:30" as today at that time, for the time picker, and back.
    private static func clock(_ text: String) -> Date {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 8, minute: parts.count > 1 ? parts[1] : 0, second: 0, of: .now) ?? .now
    }
    private static func text(_ date: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 8, c.minute ?? 0)
    }
}
