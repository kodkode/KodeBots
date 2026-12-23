import SwiftUI
import PhotosUI

/// Settings, in the sheet style: a front page of rows, each opening a page inside the same sheet.
/// What lives on the Mac (about you, usage limits, Auto Review rules) is changed there from here; how the app
/// looks and whether it notifies you belong to this phone. Keys, the vault, channels and phone pairing are not
/// here: those stay on the Mac.
struct SettingsSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    private enum Page: String { case front = "Settings", usage = "Usage", about = "About you", rules = "Auto Review", zone = "Time zone", phone = "This iPhone", mac = "Your Mac" }
    @AppStorage(Haptics.key) private var haptics = true
    @State private var page = Page.front
    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue
    @AppStorage(Notifier.key) private var notify = false
    @State private var confirm = false
    @State private var photo: PhotosPickerItem?
    @AppStorage(ProfilePicture.key) private var stamp = 0.0

    var body: some View {
        VStack(spacing: 0) {
            SheetHeader(title: page.rawValue, back: page != .front) { if page == .front { dismiss() } else { withAnimation(.snappy(duration: 0.2)) { page = .front } } }
            ScrollView {
                Group {
                    switch page {
                    case .front: front
                    case .usage: UsagePage()
                    case .about: AboutPage()
                    case .rules: RulesPage()
                    case .zone: ZonePage { withAnimation(.snappy(duration: 0.2)) { page = .front } }
                    case .phone: ThisPhonePage()
                    case .mac: mac
                    }
                }
                .padding(.horizontal, 20).padding(.bottom, 28)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .onChange(of: photo) {
            guard let item = photo else { return }
            photo = nil
            Task {
                if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data), let jpeg = Media.avatarJPEG(image) { ProfilePicture.save(jpeg) }
                else { model.error = "That picture could not be read." }
            }
        }
        .alert("Unpair this phone?", isPresented: $confirm) {
            Button("Unpair", role: .destructive) { model.unpair(); dismiss() }
            Button("Cancel", role: .cancel) {}
        } message: { Text("You will need a new pairing code from the Mac to connect again. Also remove this phone under Settings, Phone on the Mac.") }
        .sheetStyle()
    }

    private var front: some View {
        VStack(alignment: .leading, spacing: 26) {
            VStack(spacing: 10) {
                PhotosPicker(selection: $photo, matching: .images) { ProfileFace(online: true, size: 92) }
                    .accessibilityLabel("Choose your picture")
                Text("KodeBots").font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text)
                HStack(spacing: 14) {
                    PhotosPicker(selection: $photo, matching: .images) { Text(stamp > 0 ? "Change picture" : "Add your picture") }
                    if stamp > 0 { Button("Remove") { ProfilePicture.clear() } }
                }
                .font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.muted)
                StatusPill(text: !model.online ? "Looking for your Mac" : model.route == .away ? "Connected to your Mac from away" : "Connected to your Mac", tone: model.online ? .ok : .warn)
            }
            .frame(maxWidth: .infinity).padding(.top, 6)

            DetailSection(title: "This phone") {
                VStack(spacing: 0) {
                    HStack(spacing: 12) {
                        Text("Appearance").font(.reading).foregroundStyle(Theme.text)
                        Spacer(minLength: 8)
                        Picker("Appearance", selection: $appearance) {
                            ForEach(Appearance.allCases, id: \.rawValue) { Text($0.rawValue).tag($0.rawValue) }
                        }
                        .pickerStyle(.segmented).frame(maxWidth: 210)
                    }
                    .padding(.horizontal, 16).padding(.vertical, 11)
                    Hairline()
                    ToggleRow(title: "Notifications", hint: model.macCanPush ? "When a Bot finishes or needs you, also while KodeBots is closed. Each Bot has its own switch too."
                              : "When a Bot finishes or needs you. Only for a short while after you leave KodeBots: your Mac has no push key yet (on the Mac: Settings, Phone).", isOn: notify) { on in
                        if !on { notify = false; Notifier.badge(0); Task { await model.syncPush(now: true) }; return }
                        Task {
                            if await Notifier.enable() { notify = true; Push.register(); await model.syncPush(now: true) }
                            else { model.error = "Notifications are off for KodeBots. You can allow them in the Settings app, under KodeBots." }
                        }
                    }
                    Hairline()
                    ToggleRow(title: "Haptics", hint: "A light tap when you send, choose an answer or pin something.", isOn: haptics) { haptics = $0 }
                }
                .card(padding: 0)
            }

            DetailSection(title: "Your Bots") {
                VStack(spacing: 0) {
                    link(.usage, "chart.bar", detail: "")
                    Hairline()
                    link(.about, "person", detail: model.settings.aboutYou.isEmpty ? "not set" : "")
                    Hairline()
                    link(.rules, "checkmark.shield", detail: model.settings.reviewRules.isEmpty ? "no rules" : "\(model.settings.reviewRules.count)")
                    Hairline()
                    link(.zone, "globe", detail: model.settings.timezone.isEmpty ? "The Mac's" : model.settings.timezone.replacingOccurrences(of: "_", with: " "))
                    Hairline()
                    link(.phone, "iphone", detail: "Calendar, contacts…")
                }
                .card(padding: 0)
            }

            DetailSection(title: "Connection") {
                VStack(spacing: 0) { link(.mac, "desktopcomputer", detail: model.connection?.host ?? "") }.card(padding: 0)
            }
        }
    }

    private func link(_ to: Page, _ symbol: String, detail: String) -> some View {
        Button { withAnimation(.snappy(duration: 0.2)) { page = to } } label: { LinkRow(symbol: symbol, title: to.rawValue, detail: detail) }
            .buttonStyle(.plain)
    }

    private var mac: some View {
        VStack(alignment: .leading, spacing: 22) {
            VStack(spacing: 0) {
                // String(port), or the number is shown with a thousands separator ("8,797").
                row("Address") { Text(verbatim: model.connection?.host ?? "") }
                Hairline()
                row("Port") { Text(verbatim: model.connection.map { String($0.port) } ?? "") }
                Hairline()
                row("From away") { Text(verbatim: awayHost ?? "Not set up").lineLimit(1).minimumScaleFactor(0.7) }
                Hairline()
                row("Status") { Text(!model.online ? "Not reachable" : model.route == .away ? "Connected from away" : "Connected at home") }
            }
            .card(padding: 0)
            Text(awayHost == nil
                 ? "This phone talks only to your Mac, while both are on the same Wi-Fi and KodeBots is running there. Your keys, saved logins, and adding connected apps or channels stay on the Mac."
                 : "This phone talks only to your Mac: straight to it on your Wi-Fi, and through your Mac's own tunnel address when you are away. KodeBots has to be running there. Your keys, saved logins, and adding connected apps or channels stay on the Mac.")
                .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 6)
            Button("Unpair this phone") { confirm = true }
                .font(.system(.callout, weight: .medium)).foregroundStyle(Theme.danger)
                .frame(maxWidth: .infinity).padding(.vertical, 15).card(padding: 0)
        }
        .padding(.top, 8)
    }

    /// The Mac's tunnel address without the "https://", or nil if it has none.
    private var awayHost: String? { model.connection?.remote.flatMap { URL(string: $0)?.host } }

    private func row(_ label: String, @ViewBuilder value: () -> some View) -> some View {
        HStack(spacing: 12) {
            Text(label).font(.reading).foregroundStyle(Theme.text)
            Spacer(minLength: 8)
            value().font(.reading).foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
    }
}

/// The clock every Bot's daily routines keep, unless a Bot has its own: the Mac's, or one you choose.
private struct ZonePage: View {
    @EnvironmentObject private var model: AppModel
    let done: () -> Void
    @State private var query = ""

    private var zones: [String] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased().replacingOccurrences(of: " ", with: "_")
        return q.isEmpty ? TimeZone.knownTimeZoneIdentifiers : TimeZone.knownTimeZoneIdentifiers.filter { $0.lowercased().contains(q) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Daily routines run by this clock, for every Bot that has no time zone of its own. Useful while you travel.")
                .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 6)
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.muted)
                TextField("City or region", text: $query).textInputAutocapitalization(.never).autocorrectionDisabled().font(.callout)
            }
            .padding(.horizontal, 14).frame(height: 44).background(Theme.sheetField, in: Capsule())
            LazyVStack(spacing: 0) {
                if query.isEmpty {
                    row("", "Auto-detect" + (model.settings.macTimezone.isEmpty ? "" : " (\(model.settings.macTimezone.replacingOccurrences(of: "_", with: " ")))"))
                    Hairline()
                }
                ForEach(Array(zones.enumerated()), id: \.element) { index, zone in
                    if index > 0 { Hairline() }
                    row(zone, zone.replacingOccurrences(of: "_", with: " "))
                }
            }
            .card(padding: 0)
        }
        .padding(.top, 8)
    }

    private func row(_ zone: String, _ title: String) -> some View {
        Button {
            Haptics.tap()
            Task { if await model.call("PUT", "/settings", ["timezone": zone]) != nil { done() } }
        } label: {
            HStack {
                Text(title).font(.reading).foregroundStyle(Theme.text)
                Spacer()
                if zone == model.settings.timezone { Image(systemName: "checkmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text) }
            }
            .padding(.horizontal, 16).padding(.vertical, 13).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

private func grouped(_ number: Double) -> String { Int(number).formatted(.number.grouping(.automatic)) }

/// What your Bots cost, and the two limits that keep unattended work and long conversations in check.
private struct UsagePage: View {
    @EnvironmentObject private var model: AppModel
    @State private var report: UsageReport?
    @State private var cap = ""
    @State private var rollover = ""
    @FocusState private var typing: Bool   // the number pad has no return key: a Done button above it closes it

    private var byBot: [(name: String, cost: Double, tokens: Double, calls: Double)] {
        var sums: [String: (name: String, cost: Double, tokens: Double, calls: Double)] = [:]
        for row in report?.rows ?? [] {
            var entry = sums[row.botId] ?? (row.name.isEmpty ? "Deleted Bot" : row.name.trimmingCharacters(in: .whitespaces), 0, 0, 0)
            entry.cost += row.cost; entry.tokens += row.tokens; entry.calls += row.calls
            sums[row.botId] = entry
        }
        return sums.values.sorted { $0.cost != $1.cost ? $0.cost > $1.cost : $0.tokens > $1.tokens }
    }
    private var week: Double { (report?.rows ?? []).reduce(0) { $0 + $1.cost } }
    private var unpriced: Double { (report?.rows ?? []).reduce(0) { $0 + $1.unpriced } }

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Today").font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.muted)
                Text(report.map { dollars($0.today) } ?? "…").font(.system(size: 40, weight: .semibold)).monospacedDigit().foregroundStyle(Theme.text)
                if let report, report.cap > 0 {
                    let share = report.today / report.cap
                    Text("\(Int((share * 100).rounded()))% of the \(dollars(report.cap)) daily cap")
                        .font(.system(.footnote, weight: share >= 0.8 ? .semibold : .regular))
                        .foregroundStyle(share >= 0.8 ? Theme.warn : Theme.muted)
                }
                Text("At the providers' list prices, worked out from the tokens each call used. Your provider bills you; KodeBots adds nothing. Last 7 days: \(dollars(week)).")
                    .font(.small).foregroundStyle(Theme.muted).padding(.top, 4)
            }
            .card(padding: 18)

            DetailSection(title: "Last 7 days by Bot") {
                let rows = byBot, most = max(0.0001, rows.map(\.cost).max() ?? 0)
                if rows.isEmpty {
                    if report == nil { LoadingNote().padding(.leading, 6) }
                    else { Text("Nothing used yet.").font(.small).foregroundStyle(Theme.muted).padding(.leading, 6) }
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(row.name).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                                    Spacer(minLength: 8)
                                    Text(dollars(row.cost)).font(.system(.subheadline, weight: .semibold)).monospacedDigit().foregroundStyle(Theme.text)
                                }
                                GeometryReader { area in
                                    Capsule().fill(Theme.sheetField).overlay(alignment: .leading) {
                                        Capsule().fill(Theme.text).frame(width: max(6, area.size.width * row.cost / most))
                                    }
                                }
                                .frame(height: 6)
                                Text("\(grouped(row.tokens)) tokens · \(Int(row.calls)) call\(row.calls == 1 ? "" : "s")").font(.tiny).foregroundStyle(Theme.muted)
                            }
                        }
                        if unpriced > 0 {
                            Text("\(grouped(unpriced)) tokens came from models without a price, so they are not counted. Prices are set on the Mac.")
                                .font(.tiny).foregroundStyle(Theme.muted)
                        }
                    }
                    .card(padding: 16)
                }
            }

            DetailSection(title: "Limits") {
                VStack(alignment: .leading, spacing: 14) {
                    limit("Daily spending cap, in dollars", "For all Bots together. Once today's spending reaches it, routines, webhooks and Bot-to-Bot work stop until tomorrow. Messages you send yourself are never blocked. You are told at 80%. 0 means no cap.", $cap)
                    limit("Start a fresh conversation after", "Past this many tokens a Bot writes itself a summary and continues in a new conversation, so the cost per message stays level.", $rollover)
                    let newCap = Double(cap.replacingOccurrences(of: ",", with: ".")) ?? model.settings.dailyCap, newRoll = Double(rollover) ?? model.settings.rolloverTokens
                    Button("Save") {
                        typing = false
                        Task {
                            // Raising what unattended work may spend is checked like giving a Bot more reach, and so is
                            // turning the cap off.
                            let raising = model.settings.dailyCap > 0 && (newCap == 0 || newCap > model.settings.dailyCap)
                            if raising, !(await Auth.confirm("Confirm raising the daily cap.")) { return }
                            guard await model.call("PUT", "/settings", ["daily_cap_usd": min(max(newCap, 0), 100_000), "rollover_tokens": Int(min(newRoll, 900_000))]) != nil else { return }
                            fill()
                            report = await model.fetch("/usage", as: UsageReport.self)
                        }
                    }
                    .buttonStyle(PillButtonStyle(kind: .primary)).disabled(newCap == model.settings.dailyCap && newRoll == model.settings.rolloverTokens)
                }
                .card(padding: 16)
            }
        }
        .padding(.top, 8)
        .toolbar {
            ToolbarItemGroup(placement: .keyboard) { Spacer(); Button("Done") { typing = false }.fontWeight(.semibold) }
        }
        .task { report = await model.fetch("/usage", as: UsageReport.self); fill() }
    }

    private func fill() {
        let c = model.settings.dailyCap
        cap = c == c.rounded() ? String(Int(c)) : String(format: "%.2f", c)
        rollover = String(Int(model.settings.rolloverTokens))
    }

    private func limit(_ title: String, _ hint: String, _ value: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
            Text(hint).font(.tiny).foregroundStyle(Theme.muted)
            TextField("0", text: value).keyboardType(.decimalPad).focused($typing).font(.callout).fieldBox()
        }
    }
}

/// What every Bot is told about you at the start of a conversation.
private struct AboutPage: View {
    @EnvironmentObject private var model: AppModel
    @State private var text = ""
    @State private var loaded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Every Bot reads this when a conversation starts: who you are, how you like answers, what to keep in mind. It applies from each Bot's next new chat.")
                .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 6)
            TextEditor(text: $text).font(.callout).scrollContentBackground(.hidden).frame(minHeight: 260).padding(10)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            Button("Save") { Task { await model.call("PUT", "/settings", ["about_you": String(text.prefix(4000))]) } }
                .buttonStyle(PillButtonStyle(kind: .primary)).disabled(text == model.settings.aboutYou)
        }
        .padding(.top, 8)
        .onAppear { if !loaded { text = model.settings.aboutYou; loaded = true } }
    }
}

/// Your Auto Review rules, in plain words. A Bot with Auto Review on has each action checked against them.
private struct RulesPage: View {
    @EnvironmentObject private var model: AppModel
    @State private var mode = "ask"
    @State private var text = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("For Bots with Auto Review switched on, a model checks every action before it runs. Low-risk actions go ahead; the rest show you a card. These rules steer that check.")
                .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 6)
            if !model.settings.reviewRules.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(model.settings.reviewRules.enumerated()), id: \.offset) { index, rule in
                        if index > 0 { Hairline() }
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(rule.mode == "allow" ? "Allow" : "Ask").font(.system(.caption, weight: .semibold))
                                .foregroundStyle(rule.mode == "allow" ? Theme.ok : Theme.warn)
                                .padding(.horizontal, 8).padding(.vertical, 3)
                                .background(rule.mode == "allow" ? Theme.okBg : Theme.warnBg, in: Capsule())
                            Text(rule.text).font(.reading).foregroundStyle(Theme.text).frame(maxWidth: .infinity, alignment: .leading)
                            Button("Remove") {
                                var rules = model.settings.reviewRules; rules.remove(at: index)
                                // Taking away a rule that makes Bots ask loosens the check, so it is confirmed.
                                save(rules, confirm: rule.mode == "ask" ? "Confirm removing this rule." : nil)
                            }
                            .font(.small).foregroundStyle(Theme.muted)
                        }
                        .padding(.horizontal, 16).padding(.vertical, 13)
                    }
                }
                .card(padding: 0)
            }
            DetailSection(title: "New rule") {
                VStack(alignment: .leading, spacing: 12) {
                    Picker("Kind", selection: $mode) {
                        Text("Always ask").tag("ask")
                        Text("Allow").tag("allow")
                    }
                    .pickerStyle(.segmented)
                    TextField(mode == "ask" ? "Anything that touches the invoices folder" : "Reading and listing files in the workspace", text: $text, axis: .vertical)
                        .lineLimit(2...5).font(.callout).fieldBox()
                    Button("Add rule") {
                        let rule = ReviewRule(mode: mode, text: String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1000)))
                        // The words leave the field only once the Mac has the rule.
                        let written = text
                        save(model.settings.reviewRules + [rule], confirm: mode == "allow" ? "Confirm letting Bots do this without asking." : nil) { if text == written { text = "" } }
                    }
                    .buttonStyle(PillButtonStyle(kind: .primary))
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.settings.reviewRules.count >= 40)
                }
                .card(padding: 16)
            }
        }
        .padding(.top, 8)
    }

    private func save(_ rules: [ReviewRule], confirm: String?, done: @escaping () -> Void = {}) {
        Task {
            if let confirm, !(await Auth.confirm(confirm)) { return }
            if await model.call("PUT", "/settings", ["review_rules": rules.map { ["mode": $0.mode, "text": $0.text] }]) != nil { done() }
        }
    }
}
