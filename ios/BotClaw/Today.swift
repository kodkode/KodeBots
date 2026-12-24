import SwiftUI

/// "9:00 AM", "Tomorrow 9:00 AM", "Friday 9:00 AM", then a date.
private func ahead(_ ts: Double) -> String {
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    let time = date.formatted(date: .omitted, time: .shortened)
    if calendar.isDateInToday(date) { return time }
    if calendar.isDateInTomorrow(date) { return "Tomorrow \(time)" }
    let day = date.timeIntervalSinceNow < 6 * 86_400 ? date.formatted(.dateTime.weekday(.wide)) : date.formatted(.dateTime.month(.abbreviated).day())
    return "\(day) \(time)"
}

/// One place for the start of the day, as on the Mac: what waits for your OK, who is working and which routines
/// come next, what ran without you in the last 24 hours, each Bot's latest reply, and the Pages written this week. Everything opens where it lives.
struct TodayView: View {
    @EnvironmentObject private var model: AppModel
    @State private var report: TodayReport?
    @State private var stopping = false

    private func bot(_ id: String) -> Bot? { model.bots.first { $0.id == id } }
    /// Changes whenever a card appears or is answered, a Bot replies or starts or stops: then this reloads.
    private var signature: String { model.bots.map { "\($0.id)\($0.attention)\($0.running)\($0.lastTs)" }.joined(separator: "|") + "\(model.held != nil)" }
    private var waiting: [ChatItem] { (report?.waiting ?? []).filter { bot($0.botId) != nil } }
    /// Connected apps whose sign-in ran out, for the Bots that use them.
    private var signIns: [Connector] { model.connectors.filter { app in app.state == "needs-sign-in" && app.bots.contains { bot($0) != nil } } }
    private var working: [Bot] { model.bots.filter { $0.running && !$0.attention } }   // one that waits for you is listed above

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                VStack(alignment: .leading, spacing: 5) {
                    Text(Date.now.formatted(.dateTime.weekday(.wide).month(.wide).day()))
                        .font(.system(.title, weight: .semibold)).foregroundStyle(Theme.text)
                    if let report {
                        let share = report.cap > 0 ? report.spent / report.cap : 0
                        (Text(waiting.isEmpty ? "Nothing is waiting for your OK" : "\(waiting.count) waiting for your OK")
                         + Text(" · \(dollars(report.spent)) spent today").foregroundStyle(share >= 0.8 ? Theme.warn : Theme.muted))
                            .font(.small).foregroundStyle(Theme.muted)
                    } else {
                        LoadingNote().padding(.top, 4)
                    }
                }
                .padding(.horizontal, 6)

                if let since = model.held {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Everything is stopped").font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                        Text("Since \(since.formatted(date: Calendar.current.isDateInToday(since) ? .omitted : .abbreviated, time: .shortened)). No routine, watch or outside trigger starts until you resume. You can still write to a Bot.")
                            .font(.small).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                        Button("Resume") { Task { await model.hold(false) } }.font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                            .padding(.horizontal, 16).padding(.vertical, 8).background(Theme.raised, in: Capsule()).buttonStyle(.plain)
                    }
                    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.warn.opacity(0.14), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                }

                if !waiting.isEmpty {
                    DetailSection(title: "Needs your OK") {
                        VStack(alignment: .leading, spacing: 18) {
                            ForEach(waiting) { item in
                                VStack(alignment: .leading, spacing: 8) {
                                    NavigationLink(value: item.groupId.isEmpty ? Route.chat(item.botId) : Route.group(item.groupId)) {
                                        who(bot(item.botId), item.ts)
                                    }
                                    .buttonStyle(.plain)
                                    if item.kind == "secure_form" { SecureFormCard(item: item) } else if item.draft.isEmpty { ApprovalCard(item: item) } else { DraftCard(item: item) }
                                }
                            }
                        }
                    }
                }

                if !signIns.isEmpty {
                    DetailSection(title: "Needs you to sign in") {
                        group {
                            ForEach(signIns) { app in
                                HStack(spacing: 12) {
                                    AppTile(name: app.name, size: 32)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(app.name).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                                        Text("\(app.bots.compactMap { bot($0)?.name }.formatted(.list(type: .and))) cannot use it until you do. Sign in, in KodeBots on your Mac.")
                                            .font(.small).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                                    }
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 14).padding(.vertical, 11)
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                }

                if !working.isEmpty {
                    DetailSection(title: "Working now") {
                        group {
                            ForEach(working) { bot in
                                NavigationLink(value: Route.chat(bot.id)) {
                                    row(face: bot, title: bot.name, time: "", text: bot.preview.isEmpty ? "Working" : bot.preview)
                                }
                                .buttonStyle(RowButtonStyle())
                            }
                        }
                    }
                }

                if let next = report?.next.filter({ bot($0.botId) != nil }), !next.isEmpty {
                    DetailSection(title: model.held == nil ? "Coming up" : "Coming up, once you resume") {
                        group {
                            ForEach(next) { routine in
                                NavigationLink(value: Route.routine(bot: routine.botId, id: routine.id)) {
                                    row(face: bot(routine.botId), title: routine.name, by: bot(routine.botId)?.name ?? "", time: ahead(routine.at),
                                        text: routine.when.prefix(1).uppercased() + routine.when.dropFirst())
                                }
                                .buttonStyle(RowButtonStyle())
                            }
                        }
                    }
                }

                if let runs = report?.runs, !runs.isEmpty {
                    DetailSection(title: "Routines, last 24 hours") {
                        group {
                            ForEach(runs) { run in
                                NavigationLink(value: Route.chat(run.botId)) {
                                    row(face: bot(run.botId), title: run.name, by: bot(run.botId)?.name ?? "Deleted Bot", time: shortTime(run.ts),
                                        status: run.status, cost: run.cost, text: run.summary)
                                }
                                .buttonStyle(RowButtonStyle())
                            }
                        }
                    }
                }

                if let replies = report?.replies.filter({ bot($0.botId) != nil }), !replies.isEmpty {
                    DetailSection(title: "Latest replies") {
                        group {
                            ForEach(replies) { reply in
                                NavigationLink(value: Route.chat(reply.botId)) {
                                    row(face: bot(reply.botId), title: bot(reply.botId)?.name ?? "", time: shortTime(reply.ts), unread: reply.unread, text: reply.preview)
                                }
                                .buttonStyle(RowButtonStyle())
                            }
                        }
                    }
                }

                if let pages = report?.pages.filter({ bot($0.botId) != nil }), !pages.isEmpty {
                    DetailSection(title: "Pages this week") {
                        group {
                            ForEach(pages) { page in
                                NavigationLink(value: Route.page(bot: page.botId, id: page.id)) {
                                    row(face: nil, title: page.title, by: bot(page.botId)?.name ?? "", time: shortTime(page.updated), text: "")
                                }
                                .buttonStyle(RowButtonStyle())
                            }
                        }
                    }
                }

                if let report, waiting.isEmpty, signIns.isEmpty, working.isEmpty, report.next.isEmpty, report.runs.isEmpty, report.replies.isEmpty, report.pages.isEmpty {
                    Text("A quiet day so far: no routine has run and no Bot has replied in the last 24 hours.")
                        .font(.reading).foregroundStyle(Theme.muted).padding(.horizontal, 6)
                }

                if report != nil {
                    group {
                        lookBack(.record, "list.bullet", "Record", "Everything your Bots did, and every approval")
                        lookBack(.allowed, "checkmark.shield", "Allowed", "What your Bots may do without asking you")
                    }
                }
            }
            .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 30)
        }
        .background(Theme.bg)
        .navigationTitle("Today")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if model.canHold, model.held == nil {
                ToolbarItem(placement: .topBarTrailing) {
                    // Asked, as it is one tap from a page you only read; stopping one Bot from its chat is not.
                    Button { stopping = true } label: { Image(systemName: "stop.circle") }.accessibilityLabel("Stop everything")
                }
            }
        }
        .confirmationDialog("Stop every Bot now and hold all routines until you resume?", isPresented: $stopping, titleVisibility: .visible) {
            Button("Stop everything", role: .destructive) { Task { await model.hold(true) } }
        }
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .refreshable { await load() }
        .task { await load() }
        .onChange(of: signature) { Task { try? await Task.sleep(for: .milliseconds(400)); await load() } }
    }

    private func lookBack(_ route: Route, _ symbol: String, _ title: String, _ text: String) -> some View {
        NavigationLink(value: route) {
            HStack(spacing: 12) {
                Image(systemName: symbol).font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.muted)
                    .frame(width: 32, height: 32).background(Theme.raised, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                    Text(text).font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.trim)
            }
            .padding(.horizontal, 14).padding(.vertical, 11)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle())
    }

    private func load() async {
        if let fresh = await model.fetch("/today", as: TodayReport.self) { report = fresh }
    }

    private func who(_ bot: Bot?, _ ts: Double) -> some View {
        HStack(spacing: 7) {
            if let bot { BotAvatar(bot: bot, size: 20) }
            Text(bot?.name ?? "Deleted Bot").font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.text)
            Text(shortTime(ts)).font(.small).foregroundStyle(Theme.faint)
            Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.trim)
        }
        .padding(.leading, 4)
    }

    /// Rows in one soft grey group, as elsewhere on the phone.
    private func group<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 0) { content() }
            .padding(.vertical, 4)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }

    private func row(face: Bot?, title: String, by: String = "", time: String, status: String = "", cost: Double? = nil, unread: Bool = false, text: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            if let face { BotAvatar(bot: face, size: 32) } else {
                Image(systemName: "doc.text").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.muted)
                    .frame(width: 32, height: 32).background(Theme.raised, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text).lineLimit(1)
                    if unread { Circle().fill(Theme.unread).frame(width: 8, height: 8).accessibilityLabel("Unread") }
                    Spacer(minLength: 6)
                    Text(time).font(.footnote).foregroundStyle(Theme.faint).lineLimit(1)
                }
                if !by.isEmpty || !status.isEmpty {
                    HStack(spacing: 6) {
                        if !by.isEmpty { Text(by).foregroundStyle(Theme.muted) }
                        if !status.isEmpty {
                            Text(status == "done" ? "Done" : status == "error" ? "Failed" : status == "skipped" ? "Skipped" : status == "stopped" ? "Stopped" : status)
                                .foregroundStyle(status == "done" ? Theme.ok : status == "skipped" ? Theme.warn : Theme.danger)
                        }
                        if let cost { Text(dollars(cost)).foregroundStyle(Theme.faint).monospacedDigit() }
                    }
                    .font(.footnote).lineLimit(1)
                }
                if !text.isEmpty { Text(text).font(.small).foregroundStyle(Theme.muted).lineLimit(2).multilineTextAlignment(.leading) }
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// The entry for Today at the top of home: a sun where a face would be, and how many cards wait for you.
struct TodayRow: View {
    let waiting: Int
    var stopped = false
    var body: some View {
        HStack(spacing: 17) {
            Image(systemName: "sun.max").font(.system(size: 21, weight: .medium)).foregroundStyle(Theme.text)
                .frame(width: 48, height: 48).background(Theme.raised, in: Circle())
            VStack(alignment: .leading, spacing: 5) {
                Text("Today").font(.system(.title3, weight: .medium)).foregroundStyle(Theme.text)
                HStack(spacing: 10) {
                    Text(stopped ? "Everything is stopped" : waiting > 0 ? "\(waiting) waiting for your OK" : "Routines, replies and Pages")
                        .font(.body).foregroundStyle(Theme.muted).lineLimit(1)
                    Spacer(minLength: 0)
                    if waiting > 0 {
                        Text("\(waiting)").font(.system(size: 11, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                            .frame(minWidth: 17, minHeight: 17).padding(.horizontal, waiting > 9 ? 3 : 0)
                            .background(Color(hex: "#f2b84b"), in: Capsule())
                    }
                }
            }
        }
        .padding(.horizontal, 22).padding(.vertical, 14)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
