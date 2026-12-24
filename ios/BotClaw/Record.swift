import SwiftUI

/// One line of the record: a step a Bot took, an answer you gave, a sign-in, or a routine's run.
struct RecordEntry: Decodable, Identifiable {
    let id: String, botId: String, groupId: String, ts: Double, kind: String
    let status: String, tool: String, title: String, site: String, name: String, summary: String, reason: String
    let edited: Bool, isDraft: Bool, cost: Double?
    private enum Keys: String, CodingKey { case id, ts, kind, data, botId = "bot_id", groupId = "group_id" }
    private enum DataKeys: String, CodingKey { case status, tool, title, site, name, summary, reason, edited, draft, cost }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self), d = try c.nestedContainer(keyedBy: DataKeys.self, forKey: .data)
        id = c.text(.id); botId = c.text(.botId); groupId = c.text(.groupId); ts = c.number(.ts); kind = c.text(.kind)
        status = d.text(.status); tool = d.text(.tool); title = d.text(.title); site = d.text(.site); name = d.text(.name)
        summary = d.text(.summary); reason = d.text(.reason); edited = d.flag(.edited); isDraft = d.contains(.draft)
        cost = try? d.decodeIfPresent(Double.self, forKey: .cost)
    }

    private static func firstLine(_ text: String) -> String { String(text.split(separator: "\n", omittingEmptySubsequences: false).first ?? "") }
    /// What happened, in a word or two, and whether it is worth a colour.
    var word: (text: String, color: Color) {
        switch kind {
        case "run":
            return (["done": "Done", "error": "Failed", "stopped": "Stopped", "skipped": "Skipped"][status] ?? status,
                    status == "done" ? Theme.ok : status == "skipped" ? Theme.warn : Theme.danger)
        case "secure_form":
            return status == "filled" ? ("Signed in", Theme.ok) : ("Sign-in closed", Theme.warn)
        case "approval":
            return (answerLabel(status, draft: isDraft, edited: edited),
                    status == "deny" ? Theme.danger : status == "expired" || status == "stopped" ? Theme.warn : Theme.ok)
        default:
            return (stepLabel(tool: tool, status: status), status == "error" ? Theme.danger : Theme.muted)
        }
    }
    var about: String { Self.firstLine(kind == "run" ? name : kind == "secure_form" ? site : kind == "approval" ? title : summary) }
    var detail: String {
        let text = Self.firstLine(kind == "run" ? summary : kind == "approval" ? (status == "auto" && !reason.isEmpty ? reason : summary) : "")
        return text == about ? "" : text
    }
}
struct RecordResponse: Decodable {
    let entries: LenientList<RecordEntry>
    let more: Bool
    let until: Double
}

/// Everything the Bots did, newest first, with every approval you gave or refused, as on the Mac. A line opens its chat.
struct RecordView: View {
    @EnvironmentObject private var model: AppModel
    @State private var entries: [RecordEntry]?
    @State private var more = false
    @State private var until = 0.0
    @State private var taken = 0      // how many lines the Mac has sent, counting any this app could not read
    @State private var busy = false
    @State private var filter = Filter.all
    @State private var query = ""

    private enum Filter: String, CaseIterable, Identifiable {
        case all, answers, runs, steps
        var id: String { rawValue }
        var title: String { switch self { case .all: "Everything"; case .answers: "Approvals"; case .runs: "Routines"; case .steps: "Steps" } }
    }
    private var words: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var asked: String { filter.rawValue + "\n" + words }
    private var signature: String { model.bots.map { "\($0.id)\($0.attention)\($0.running)\($0.lastTs)" }.joined(separator: "|") }

    private var days: [(day: String, entries: [RecordEntry])] {
        var out: [(day: String, entries: [RecordEntry])] = []
        for entry in entries ?? [] {
            let date = Date(timeIntervalSince1970: entry.ts / 1000), calendar = Calendar.current
            let day = calendar.isDateInToday(date) ? "Today" : calendar.isDateInYesterday(date) ? "Yesterday"
                : date.formatted(.dateTime.weekday(.wide).month(.wide).day())
            if out.last?.day == day { out[out.count - 1].entries.append(entry) } else { out.append((day: day, entries: [entry])) }
        }
        return out
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 22) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Filter.allCases) { choice in
                            Button { filter = choice } label: {
                                Text(choice.title).font(.system(.subheadline, weight: .medium))
                                    .foregroundStyle(filter == choice ? Theme.onSolid : Theme.text)
                                    .padding(.horizontal, 15).padding(.vertical, 8)
                                    .background(filter == choice ? Theme.solid : Theme.surface, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(filter == choice ? .isSelected : [])
                        }
                    }
                }
                if entries == nil {
                    LoadingNote().frame(maxWidth: .infinity).padding(.top, 60)
                } else if days.isEmpty {
                    Text(filter == .all && words.isEmpty ? "Nothing yet. What your Bots do, and what you allow or refuse, is listed here." : "Nothing in the record matches.")
                        .font(.reading).foregroundStyle(Theme.muted).padding(.horizontal, 6)
                }
                ForEach(days, id: \.day) { day in
                    DetailSection(title: day.day) {
                        VStack(spacing: 0) {
                            ForEach(day.entries) { entry in
                                NavigationLink(value: entry.groupId.isEmpty ? Route.chat(entry.botId) : Route.group(entry.groupId)) { row(entry) }
                                    .buttonStyle(RowButtonStyle())
                            }
                        }
                        .padding(.vertical, 4)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                    }
                }
                if more {
                    Button(busy ? "Loading…" : "Show earlier") { Task { await older() } }
                        .buttonStyle(PillButtonStyle()).disabled(busy).frame(maxWidth: .infinity)
                }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 30)
        }
        .background(Theme.bg)
        .navigationTitle("Record")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .searchable(text: $query, prompt: "Search the record")
        .refreshable { await load() }
        // Read again when what is asked for changes; while typing, only once the words have settled.
        .task(id: asked) {
            if !words.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
            if !Task.isCancelled { await load() }
        }
        // While older lines are open the list stays as it is: reading is not interrupted.
        .onChange(of: signature) { if taken <= 60 { Task { try? await Task.sleep(for: .milliseconds(400)); await load() } } }
    }

    private func fetch(_ extra: [URLQueryItem] = []) async -> RecordResponse? {
        var parts = URLComponents()
        parts.queryItems = [URLQueryItem(name: "kind", value: filter.rawValue), URLQueryItem(name: "q", value: words)] + extra
        // "+" is a space to the Mac, and URLComponents leaves it as it is.
        let ask = (parts.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
        return await model.fetch("/record?" + ask, as: RecordResponse.self)
    }
    private func load() async {
        let before = asked
        let answer = await fetch()
        guard before == asked else { return }   // something else was asked for meanwhile
        guard let answer else { if entries == nil { entries = [] }; return }
        entries = answer.entries.values; more = answer.more; until = answer.until; taken = 60
    }
    private func older() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        let before = asked
        guard let answer = await fetch([URLQueryItem(name: "until", value: String(Int(until))), URLQueryItem(name: "skip", value: String(taken))]), before == asked else { return }
        let known = Set((entries ?? []).map(\.id))
        entries = (entries ?? []) + answer.entries.values.filter { !known.contains($0.id) }
        more = answer.more; taken += 60
    }

    private func row(_ entry: RecordEntry) -> some View {
        HStack(alignment: .top, spacing: 12) {
            if let bot = model.bots.first(where: { $0.id == entry.botId }) { BotAvatar(bot: bot, size: 28) }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(entry.word.text).font(.system(.footnote, weight: .medium)).foregroundStyle(entry.word.color).lineLimit(1)
                    Spacer(minLength: 6)
                    if let cost = entry.cost { Text(dollars(cost)).font(.footnote).foregroundStyle(Theme.faint).monospacedDigit() }
                    Text(Date(timeIntervalSince1970: entry.ts / 1000).formatted(date: .omitted, time: .shortened)).font(.footnote).foregroundStyle(Theme.faint).lineLimit(1)
                }
                if !entry.about.isEmpty { Text(entry.about).font(.callout).foregroundStyle(Theme.text).lineLimit(2).multilineTextAlignment(.leading) }
                if !entry.detail.isEmpty { Text(entry.detail).font(.small).foregroundStyle(Theme.muted).lineLimit(1) }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// Everything the Bots may do without asking you, Bot by Bot, and one tap to take each back. The phone never adds to
/// it: "Always allow" is chosen on the Mac.
struct AllowedView: View {
    @EnvironmentObject private var model: AppModel
    @State private var rules: [BotRule]?
    @State private var busy = false

    struct BotRule: Decodable, Identifiable {
        let rule: Rule, botId: String, ts: Double
        var id: String { rule.id }
        private enum Keys: String, CodingKey { case ts, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            rule = try Rule(from: decoder)
            let c = try decoder.container(keyedBy: Keys.self)
            botId = c.text(.botId); ts = c.number(.ts)
        }
    }
    private struct Answer: Decodable { let rules: LenientList<BotRule> }

    private func own(_ bot: Bot) -> [BotRule] { (rules ?? []).filter { $0.botId == bot.id } }
    private var listed: [Bot] { model.bots.filter { $0.autoReview || !own($0).isEmpty } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Text("What your Bots may do without asking you, beyond their own files and notes.")
                    .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 6)
                if rules == nil {
                    LoadingNote().frame(maxWidth: .infinity).padding(.top, 60)
                } else if listed.isEmpty {
                    Text("Nothing. Every command, website and app asks you first. When you choose “Always allow” on a card on your Mac, it is listed here, and you can take it back.")
                        .font(.reading).foregroundStyle(Theme.muted).padding(.horizontal, 6)
                } else {
                    ForEach(listed) { bot in section(bot) }
                    Text("What you remove asks again from its next use.").font(.tiny).foregroundStyle(Theme.muted).padding(.horizontal, 6)
                }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 30)
        }
        .background(Theme.bg)
        .navigationTitle("Allowed")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .refreshable { await load() }
        .task { await load() }
    }

    private func section(_ bot: Bot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            NavigationLink(value: Route.details(bot.id)) {
                HStack(spacing: 7) {
                    BotAvatar(bot: bot, size: 20)
                    Text(bot.name).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.trim)
                }
                .padding(.leading, 4)
            }
            .buttonStyle(.plain)
            VStack(spacing: 0) {
                if bot.autoReview {
                    line("Auto Review", "Lets low-risk actions through after a check", action: "Turn off") {
                        await model.call("PATCH", "/bots/\(bot.id)", ["auto_review": false], detailsOf: bot.id)
                        await model.refresh()
                    }
                }
                ForEach(Array(own(bot).enumerated()), id: \.element.id) { index, entry in
                    if index > 0 || bot.autoReview { Hairline() }
                    line(entry.rule.words(model.connectors), entry.ts > 0 ? "Since \(Date(timeIntervalSince1970: entry.ts / 1000).formatted(date: .abbreviated, time: .omitted))" : "", action: "Remove") {
                        await model.call("DELETE", "/rules/\(entry.id)", detailsOf: bot.id)
                    }
                }
            }
            .card(padding: 0)
        }
    }

    private func line(_ text: String, _ note: String, action: String, run: @escaping () async -> Void) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(text).font(.reading).foregroundStyle(Theme.text)
                if !note.isEmpty { Text(note).font(.tiny).foregroundStyle(Theme.muted) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action) {
                busy = true
                Task { await run(); await load(); busy = false }
            }
            .font(.small).foregroundStyle(Theme.muted).disabled(busy)
            .accessibilityLabel("\(action): \(text)")
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
    }

    private func load() async {
        if let answer = await model.fetch("/rules", as: Answer.self) { rules = answer.rules.values } else if rules == nil { rules = [] }
    }
}
