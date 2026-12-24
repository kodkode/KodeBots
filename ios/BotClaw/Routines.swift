import SwiftUI
import UIKit

/// One routine, laid out as on the Mac: Active switch, Delete and Test run, then its name, its instruction,
/// when it runs and its run history. With no routine given, the form makes a new one.
struct RoutineView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let botId: String
    let routineId: String?

    private enum When: String, CaseIterable {
        case daily = "Every day at", days = "On chosen days at", once = "Once, on a date", interval = "Every N minutes", webhook = "When a webhook, GitHub or Linear calls"
        case email = "When an email arrives", slack = "When a Slack message arrives", watch = "When a web page shows something new"
    }
    @State private var url = ""
    @State private var every = 15
    private enum Source: String, CaseIterable { case generic = "A script or app, with its key", github = "GitHub", linear = "Linear" }
    @State private var source = Source.generic
    @State private var secret = ""
    @State private var from = ""
    @State private var subject = ""
    @State private var channel = ""
    @State private var contains = ""
    @State private var madeURL: String?
    @State private var name = ""
    @State private var prompt = ""
    @State private var when = When.daily
    @State private var time = RoutineView.clock("08:00")
    @State private var minutes = 60
    @State private var days: Set<String> = [Schedule.week[Calendar.current.component(.weekday, from: .now) - 1]]
    @State private var date = Calendar.current.date(byAdding: .day, value: 1, to: .now) ?? .now
    @State private var fresh = false
    @State private var loaded = false
    @State private var hookKey: String?
    @State private var confirmDelete = false
    @State private var busy = false

    private var routine: Routine? { model.extras[botId]?.routines.first { $0.id == routineId } }
    private var ready: Bool {
        !name.trimmingCharacters(in: .whitespaces).isEmpty && !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && minutes >= 5
            && (routine != nil || when != .webhook || source != .linear || secret.trimmingCharacters(in: .whitespaces).count >= 16)
            && (when != .days || !days.isEmpty)
            && (when != .watch || watchesApp || url.trimmingCharacters(in: .whitespaces).lowercased().hasPrefix("http"))
    }
    /// A watch on a connected app is set up on the Mac; here only how often it looks and what counts can change.
    private var watchesApp: Bool { routine?.kind == "watch" && routine?.trigger.target == "app" }
    private var trigger: [String: Any] {
        switch when {
        case .webhook: ["source": "\(source)"]
        case .email: ["from": from, "subject": subject]
        case .slack: ["channel": channel, "contains": contains]
        case .watch: watchesApp ? ["minutes": every, "contains": contains]
            : ["target": "page", "url": url.trimmingCharacters(in: .whitespaces), "minutes": every, "contains": contains]
        default: [:]
        }
    }
    private var schedule: Schedule {
        switch when {
        case .daily: Schedule(type: "daily", time: Self.text(time))
        case .days: Schedule(type: "daily", time: Self.text(time), days: Schedule.week.filter(days.contains))
        case .once: Schedule(type: "once", time: Self.text(time), date: Self.day.string(from: date))
        default: Schedule(type: "interval", minutes: minutes)
        }
    }
    private var changed: Bool {
        guard let routine else { return true }
        return name != routine.name || prompt != routine.prompt || fresh != routine.fresh
            || (routine.kind == "schedule" && schedule != routine.schedule)
            || (routine.kind == "email" && (from != (routine.trigger.from ?? "") || subject != (routine.trigger.subject ?? "")))
            || (routine.kind == "slack" && (channel != (routine.trigger.channel ?? "") || contains != (routine.trigger.contains ?? "")))
            || (routine.kind == "watch" && (url != (routine.trigger.url ?? "") || every != (routine.trigger.minutes ?? 15) || contains != (routine.trigger.contains ?? "")))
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
                ToggleRow(title: "Start fresh each run", hint: fresh
                          ? "Each run starts a new conversation, without what was said in this chat, so it costs less as the chat grows. The Bot's memory and Pages are still there, and the chat is told what the last run reported."
                          : "Each run continues this chat and reads all of it again. Turn this on when a run does not need what was said here.",
                          isOn: fresh) { fresh = $0 }
                    .card(padding: 0)
                if let madeURL { keyCard(hookKey, url: madeURL) } else {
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
            // Also when the phone read this Bot before the routine was made: Today can open one it has not heard of.
            if model.extras[botId] == nil || (routineId != nil && routine == nil) { await model.reloadDetails(botId) }
            fill()
        }
    }

    private func controls(_ routine: Routine) -> some View {
        VStack(spacing: 0) {
            ToggleRow(title: routine.enabled ? "Active" : routine.finished ? "Finished" : "Paused",
                      hint: routine.finished ? "Its time has passed, so it is off. Choose a later date and save to use it again." : "", isOn: routine.enabled) { on in
                Task { await model.call("PATCH", "/routines/\(routine.id)", ["enabled": on], detailsOf: botId) }
            }
            .disabled(routine.finished)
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
                Text("\(routine.scheduleText.prefix(1).uppercased() + routine.scheduleText.dropFirst()). Its address: \(routine.hookUrl ?? "")")
                    .font(.small).foregroundStyle(Theme.muted).textSelection(.enabled)
                if !routine.hookPublic, routine.trigger.source != "generic" {
                    Text("GitHub and Linear can reach it only through away access (Settings on the Mac → Phone → Away from home).").font(.small).foregroundStyle(Theme.warn)
                }
            } else if let routine, routine.kind == "email" || routine.kind == "slack" {
                Text(routine.scheduleText.prefix(1).uppercased() + routine.scheduleText.dropFirst()).font(.small).foregroundStyle(Theme.muted)
                filters
            } else if let routine, routine.kind == "watch" {
                Text(routine.scheduleText.prefix(1).uppercased() + routine.scheduleText.dropFirst()).font(.small).foregroundStyle(Theme.muted)
                watching
            } else {
                Menu {
                    ForEach(When.allCases.filter { routine == nil || Self.byClock.contains($0) }, id: \.self) { choice in Button(choice.rawValue) { when = choice } }
                } label: {
                    HStack {
                        Text(when.rawValue).font(.callout).foregroundStyle(Theme.text)
                        Spacer()
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.muted)
                    }
                    .fieldBox(inCard: true)
                }
                if when == .days {
                    HStack(spacing: 5) {
                        ForEach(Schedule.week, id: \.self) { one in
                            let on = days.contains(one)
                            Button { Haptics.tap(); if on { days.remove(one) } else { days.insert(one) } } label: {
                                Text(one.capitalized).font(.system(.caption, weight: .medium)).lineLimit(1).minimumScaleFactor(0.7)
                                    .foregroundStyle(on ? Theme.onSolid : Theme.muted)
                                    .frame(maxWidth: .infinity, minHeight: 38)
                                    .background(on ? Theme.solid : Theme.raised, in: Capsule())
                            }
                            .buttonStyle(PressStyle())
                            .accessibilityLabel(Self.dayNames[one] ?? one).accessibilityAddTraits(on ? .isSelected : [])
                        }
                    }
                    if days.isEmpty { Text("Choose at least one day.").font(.small).foregroundStyle(Theme.warn) }
                }
                if when == .once {
                    DatePicker("Date", selection: $date, in: min(date, Calendar.current.startOfDay(for: .now))..., displayedComponents: .date).font(.reading).foregroundStyle(Theme.text)
                }
                if when == .daily || when == .days || when == .once {
                    DatePicker("Time", selection: $time, displayedComponents: .hourAndMinute).font(.reading).foregroundStyle(Theme.text)
                } else if when == .interval {
                    Stepper(value: $minutes, in: 5...10080, step: minutes < 60 ? 5 : 30) {
                        Text(minutes % 60 == 0 ? "Every \(minutes / 60) hour\(minutes == 60 ? "" : "s")" : "Every \(minutes) minutes").font(.reading).foregroundStyle(Theme.text)
                    }
                } else if when == .webhook {
                    Picker("Who calls it", selection: $source) { ForEach(Source.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                        .pickerStyle(.menu).tint(Theme.text)
                    if source == .linear {
                        TextField("Linear's signing secret", text: $secret).font(.callout).textInputAutocapitalization(.never).autocorrectionDisabled().fieldBox(inCard: true)
                    }
                    Text("What it sends reaches the Bot as data, never as your instruction, and counts toward your daily cap. At most 30 runs an hour.")
                        .font(.small).foregroundStyle(Theme.muted)
                } else if when == .watch {
                    watching
                } else {
                    filters
                }
            }
            if let routine, routine.enabled, let next = routine.nextRun {
                Text("Next run \(Date(timeIntervalSince1970: next / 1000).formatted(.dateTime.day().month(.abbreviated).hour().minute()))").font(.tiny).foregroundStyle(Theme.muted)
            }
        }
        .card()
    }

    /// A routine that runs when a web page shows something new. The Mac reads the page on its own, on an interval.
    @ViewBuilder private var watching: some View {
        let inner = RoundedRectangle(cornerRadius: 14, style: .continuous)
        if !watchesApp {
            FormField(label: "Address") {
                TextField("https://example.com/prices", text: $url).font(.callout).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled().fieldBox(inCard: true)
            }
        }
        Stepper(value: $every, in: (watchesApp ? 10 : 15)...10080, step: every < 60 ? 5 : 30) {
            Text(every % 60 == 0 ? "Checked every \(every / 60) hour\(every == 60 ? "" : "s")" : "Checked every \(every) minutes").font(.reading).foregroundStyle(Theme.text)
        }
        FormField(label: "Only when the new text mentions") {
            TextField("in stock, or empty for anything new", text: $contains).font(.callout).fieldBox(inCard: true)
        }
        Text(watchesApp ? "Which app is watched is changed on the Mac. What is new reaches the Bot as data, never as your instruction, and each run counts toward your daily cap."
             : "Your Mac reads the page itself: not signed in, and without running the page's scripts, so a page that needs a login or fills in after loading cannot be watched. Up to 5 pages in all. What is there when you save counts as seen. What is new reaches the Bot as data, never as your instruction, and each run counts toward your daily cap. To watch a connected app instead, set it up on the Mac.")
            .font(.small).foregroundStyle(Theme.muted)
        if let status = routine?.watch {
            if let error = status.error, !error.isEmpty {
                Text(error.hasPrefix("Paused") ? error : "The last check failed: \(error)").font(.small).foregroundStyle(Theme.warn)
            } else if let checked = status.checked {
                Text("Last checked \(Date(timeIntervalSince1970: checked / 1000).formatted(.dateTime.day().month(.abbreviated).hour().minute()))").font(.tiny).foregroundStyle(Theme.muted)
            }
        }
    }

    /// An email's or a Slack message's filters: words to find, anywhere, ignoring case. Empty matches all.
    @ViewBuilder private var filters: some View {
        if when == .email || routine?.kind == "email" {
            FormField(label: "From contains") { TextField("billing@vendor.com, or empty for anyone", text: $from).font(.callout).textInputAutocapitalization(.never).autocorrectionDisabled().fieldBox(inCard: true) }
            FormField(label: "Subject contains") { TextField("invoice", text: $subject).font(.callout).fieldBox(inCard: true) }
            Text("For mail sent to the Bots' mailbox by anyone other than you, whose sender the mail server verified. Your own mail still goes to chat.")
                .font(.small).foregroundStyle(Theme.muted)
        } else {
            FormField(label: "Channel") { TextField("#support, or empty for any", text: $channel).font(.callout).textInputAutocapitalization(.never).autocorrectionDisabled().fieldBox(inCard: true) }
            FormField(label: "Message contains") { TextField("urgent", text: $contains).font(.callout).fieldBox(inCard: true) }
            Text("For messages in Slack channels the KodeBots Slack app was invited to.").font(.small).foregroundStyle(Theme.muted)
        }
    }

    /// The webhook's key is shown once, here. The Mac never sends it again. Linear's secret is the person's own.
    private func keyCard(_ key: String?, url: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let key {
                Text("Key for this webhook, shown only once").font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.warn)
                Text(key).font(.mono).foregroundStyle(Theme.text).textSelection(.enabled)
            }
            Text("Address: \(url)").font(.small).foregroundStyle(Theme.text).textSelection(.enabled)
            Text(source == .github ? "In GitHub: the repository's Settings → Webhooks → Add webhook. Payload URL: the address; Content type: application/json; Secret: the key."
                 : source == .linear ? "In Linear: Settings → API → Webhooks. URL: the address. The signing secret is the one you pasted."
                 : "POST to the address with the key as a Bearer token.").font(.small).foregroundStyle(Theme.muted)
            HStack(spacing: 8) {
                if let key { Button("Copy key") { UIPasteboard.general.string = key }.buttonStyle(PillButtonStyle()) }
                Button("Copy address") { UIPasteboard.general.string = url }.buttonStyle(PillButtonStyle())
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
        name = routine.name; prompt = routine.prompt; when = Self.when(of: routine); fresh = routine.fresh
        if let chosen = routine.schedule?.days { days = Set(chosen) }
        if let set = routine.schedule?.date.flatMap(Self.day.date(from:)) { date = set }
        from = routine.trigger.from ?? ""; subject = routine.trigger.subject ?? ""; channel = routine.trigger.channel ?? ""; contains = routine.trigger.contains ?? ""
        time = Self.clock(routine.schedule?.time ?? "08:00"); minutes = routine.schedule?.minutes ?? 60
        url = routine.trigger.url ?? ""; every = routine.trigger.minutes ?? 15
    }

    private func save() async {
        busy = true; defer { busy = false }
        let fields: [String: Any] = ["name": name.trimmingCharacters(in: .whitespaces), "prompt": prompt.trimmingCharacters(in: .whitespacesAndNewlines), "fresh": fresh]
        if let routine {
            var body = routine.kind == "schedule" ? fields.merging(["schedule": schedule.body]) { $1 } : fields
            if routine.kind == "email" || routine.kind == "slack" || routine.kind == "watch" { body["trigger"] = trigger }
            await model.call("PATCH", "/routines/\(routine.id)", body, detailsOf: botId)
        } else {
            var body = fields
            switch when {
            case .daily, .days, .once, .interval: body["kind"] = "schedule"; body["schedule"] = schedule.body
            case .webhook: body["kind"] = "webhook"; body["trigger"] = trigger; if source == .linear { body["secret"] = secret.trimmingCharacters(in: .whitespaces) }
            case .email: body["kind"] = "email"; body["trigger"] = trigger
            case .slack: body["kind"] = "slack"; body["trigger"] = trigger
            case .watch: body["kind"] = "watch"; body["trigger"] = trigger
            }
            guard let made = await model.call("POST", "/bots/\(botId)/routines", body, as: Created.self, detailsOf: botId) else { return }
            if when == .webhook { hookKey = made.hookKey; madeURL = made.hookUrl ?? "" } else { dismiss() }
        }
    }

    private static func when(of routine: Routine) -> When {
        switch routine.kind { case "webhook": .webhook; case "email": .email; case "slack": .slack; case "watch": .watch; default:
            switch routine.schedule?.type { case "daily": routine.schedule?.days == nil ? .daily : .days; case "once": .once; default: .interval }
        }
    }
    /// The kinds that run by the clock; the others wait for something from outside.
    private static let byClock: [When] = [.daily, .days, .once, .interval]
    private static let dayNames = ["sun": "Sunday", "mon": "Monday", "tue": "Tuesday", "wed": "Wednesday", "thu": "Thursday", "fri": "Friday", "sat": "Saturday"]
    /// "2026-12-25", whatever calendar this phone shows.
    private static let day: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.calendar = Calendar(identifier: .gregorian); f.dateFormat = "yyyy-MM-dd"
        return f
    }()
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
