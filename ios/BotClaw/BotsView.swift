import SwiftUI

func shortTime(_ ts: Double) -> String {
    guard ts > 0 else { return "" }
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(.dateTime.month(.defaultDigits).day())
}

/// Home: the app name, search and settings, then your Bots arranged as on the Mac: pinned ones as tiles,
/// the rest by most recent, then named sections, with hidden Bots tucked away at the end.
struct BotsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showSettings = false
    @State private var newBot = false
    @State private var newGroup = false
    @StateObject private var nav = Nav()
    @State private var searching = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var showHidden = false
    @StateObject private var dialogs = BotDialogs()

    private var wanted: String { query.trimmingCharacters(in: .whitespaces).lowercased() }
    /// What a search finds, hidden Bots included: looking for one by name is how you get it back.
    private var matches: [Bot] {
        model.bots.filter { $0.name.lowercased().contains(wanted) || $0.label.lowercased().contains(wanted) || $0.section.lowercased().contains(wanted) || $0.preview.lowercased().contains(wanted) }
    }
    private var pinned: [Bot] { model.bots.filter { !$0.hidden && $0.pinned } }
    private var loose: [Bot] { model.bots.filter { !$0.hidden && !$0.pinned && $0.section.isEmpty }.sorted { $0.lastTs > $1.lastTs } }
    private var sections: [(name: String, bots: [Bot])] {
        let rest = model.bots.filter { !$0.hidden && !$0.pinned && !$0.section.isEmpty }
        return Set(rest.map(\.section)).sorted().map { name in (name, rest.filter { $0.section == name }) }
    }
    private var hidden: [Bot] { model.bots.filter(\.hidden) }

    var body: some View {
        NavigationStack(path: $nav.path) {
            ScrollView {
                LazyVStack(spacing: 2) {
                    if !wanted.isEmpty {
                        ForEach(matches) { row($0) }
                        if matches.isEmpty { emptyNote }
                    } else {
                        if !pinned.isEmpty { tiles }
                        if !model.groups.isEmpty {
                            SectionLabel("Groups").padding(.horizontal, 12).padding(.top, pinned.isEmpty ? 4 : 10).padding(.bottom, 4)
                            ForEach(model.groups) { group in
                                NavigationLink(value: Route.group(group.id)) { GroupRow(group: group) }.buttonStyle(RowButtonStyle())
                            }
                            if !loose.isEmpty { SectionLabel("Bots").padding(.horizontal, 12).padding(.top, 18).padding(.bottom, 4) }
                        }
                        ForEach(loose) { row($0) }
                        ForEach(sections, id: \.name) { section in
                            SectionLabel(section.name).padding(.horizontal, 12).padding(.top, 18).padding(.bottom, 4)
                            ForEach(section.bots) { row($0) }
                        }
                        if !hidden.isEmpty {
                            Button { withAnimation(.snappy(duration: 0.2)) { showHidden.toggle() } } label: {
                                HStack(spacing: 6) {
                                    SectionLabel("Hidden Bots · \(hidden.count)")
                                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.faint)
                                        .rotationEffect(.degrees(showHidden ? 90 : 0))
                                }
                                .padding(.horizontal, 12).padding(.top, 18).padding(.bottom, 4).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            if showHidden { ForEach(hidden) { row($0) } }
                        }
                        if model.bots.isEmpty { emptyNote }
                    }
                }
                .padding(.horizontal, 8).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.immediately)
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .background(Theme.bg)
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await model.refresh() }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .chat(let id): ChatView(botId: id)
                case .details(let id): BotDetailsView(botId: id)
                case .routine(let bot, let id): RoutineView(botId: bot, routineId: id)
                case .page(let bot, let id): PageView(botId: bot, pageId: id)
                case .group(let id): GroupChatView(groupId: id)
                case .computer(let id): ComputerView(botId: id)
                case .folder(let path): FolderView(path: path)
                case .file(let path): FileView(path: path)
                }
            }
            .sheet(isPresented: $showSettings) { SettingsSheet() }
            .sheet(isPresented: $newBot) { NewBotSheet { id in nav.path = [.chat(id)] } }
            .sheet(isPresented: $newGroup) { NewGroupSheet { id in nav.path = [.group(id)] } }
            .botDialogs(dialogs)
            #if DEBUG
            // For automated checks: "-openBot <name>" opens that Bot's chat, "-openSettings 1" the settings sheet.
            .onChange(of: model.bots.count) {
                if nav.path.isEmpty, let name = UserDefaults.standard.string(forKey: "openBot"), let bot = model.bots.first(where: { $0.name == name }) {
                    // "-openDetails 1" goes on to that Bot's details.
                    nav.path = UserDefaults.standard.bool(forKey: "openDetails") ? [.chat(bot.id), .details(bot.id)] : [.chat(bot.id)]
                }
                if UserDefaults.standard.bool(forKey: "openSettings") { showSettings = true }
            }
            #endif
        }
        .environmentObject(nav)
    }

    private func row(_ bot: Bot) -> some View {
        NavigationLink(value: Route.chat(bot.id)) { BotRow(bot: bot) }
            .buttonStyle(RowButtonStyle())
            .contextMenu { BotMenuItems(bot: bot, dialogs: dialogs) }
    }

    /// Pinned Bots: large faces, four to a row, the name underneath.
    private var tiles: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 4), spacing: 6) {
            ForEach(pinned) { bot in
                NavigationLink(value: Route.chat(bot.id)) {
                    VStack(spacing: 6) {
                        BotAvatar(bot: bot, size: 60).overlay(alignment: .bottomTrailing) { BotMark(bot: bot) }
                        Text(bot.name).font(.system(.caption, weight: bot.unread ? .semibold : .regular)).foregroundStyle(Theme.text)
                            .lineLimit(2).multilineTextAlignment(.center).frame(maxWidth: .infinity, minHeight: 30, alignment: .top)
                    }
                    .padding(.top, 10).padding(.horizontal, 2).contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle())
                .contextMenu { BotMenuItems(bot: bot, dialogs: dialogs) }
                .accessibilityLabel(bot.name)
            }
        }
        .padding(.horizontal, 4).padding(.bottom, 8)
    }

    private var header: some View {
        VStack(spacing: 10) {
            HStack(spacing: 2) {
                Text("KodeBots").font(.system(.title, weight: .semibold)).tracking(-0.5).foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                if !model.online { StatusPill(text: "Connecting", tone: .warn).padding(.leading, 10) }
                Spacer(minLength: 8)
                Button {
                    withAnimation(.snappy(duration: 0.2)) { searching.toggle() }
                    if searching { searchFocused = true } else { query = "" }
                } label: { RoundIcon(symbol: searching ? "xmark" : "magnifyingglass") }
                    .accessibilityLabel(searching ? "Close search" : "Search")
                Menu {
                    Button("New Bot", systemImage: "plus.circle") { newBot = true }
                    Button("New group chat", systemImage: "person.2") { newGroup = true }
                } label: { RoundIcon(symbol: "plus") }
                    .accessibilityLabel("New Bot or group chat")
                Button { showSettings = true } label: { RoundIcon(symbol: "gearshape") }
                    .accessibilityLabel("Settings")
            }
            if searching {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.faint)
                    TextField("Search Bots", text: $query).focused($searchFocused).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.search)
                }
                .fieldBox()
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .padding(.leading, 18).padding(.trailing, 10).padding(.top, 6).padding(.bottom, 8)
        .background(Theme.bg)
    }

    @ViewBuilder private var emptyNote: some View {
        let text = !wanted.isEmpty ? "No Bot matches “\(query)”."
            : model.online ? "No Bots yet. Tap + to create your first one."
            : "Looking for your Mac…"
        Text(text).font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 30)
    }
}

/// The mark at the corner of a tile's face: needs your answer, working, or unread.
struct BotMark: View {
    let bot: Bot
    var body: some View {
        if bot.attention {
            Text("!").font(.system(size: 11, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                .frame(width: 18, height: 18).background(Color(hex: "#e6b65c"), in: Circle())
                .overlay(Circle().stroke(Theme.bg, lineWidth: 2)).accessibilityLabel("Needs your OK")
        } else if bot.running {
            Circle().fill(Theme.ok).frame(width: 13, height: 13).overlay(Circle().stroke(Theme.bg, lineWidth: 2.5)).accessibilityLabel("Working")
        } else if bot.unread {
            Circle().fill(Theme.text).frame(width: 11, height: 11).overlay(Circle().stroke(Theme.bg, lineWidth: 2.5)).accessibilityLabel("Unread")
        }
    }
}

/// A group chat in the list: its first two Bots' faces, its name and the latest line.
struct GroupRow: View {
    @EnvironmentObject private var model: AppModel
    let group: GroupChat

    var body: some View {
        let faces = group.memberIds.prefix(2).compactMap { id in model.bots.first { $0.id == id } }
        HStack(spacing: 13) {
            ZStack {
                ForEach(Array(faces.enumerated()), id: \.element.id) { index, bot in
                    BotAvatar(bot: bot, size: 32)
                        .offset(x: index == 0 ? -8 : 8, y: index == 0 ? -6 : 6)
                }
            }
            .frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(group.name).font(.system(.callout, weight: group.unread ? .semibold : .medium)).foregroundStyle(Theme.text).lineLimit(1)
                    Spacer(minLength: 6)
                    Text(shortTime(group.lastTs)).font(.tiny).foregroundStyle(Theme.muted)
                }
                HStack(spacing: 8) {
                    Text(group.running ? "Working…" : (group.preview.isEmpty ? "\(group.memberIds.count) Bots" : group.preview))
                        .font(.reading).foregroundStyle(group.unread ? Theme.text : Theme.muted).lineLimit(1)
                    Spacer(minLength: 0)
                    if group.unread { Circle().fill(Theme.text).frame(width: 8, height: 8).accessibilityLabel("Unread") }
                }
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

struct BotRow: View {
    let bot: Bot

    var body: some View {
        HStack(spacing: 13) {
            BotAvatar(bot: bot, size: 48)
                .overlay(alignment: .bottomTrailing) {
                    if bot.running {
                        Circle().fill(Theme.ok).frame(width: 12, height: 12)
                            .overlay(Circle().stroke(Theme.bg, lineWidth: 2.5))
                            .accessibilityLabel("Working")
                    }
                }
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(bot.name).font(.system(.callout, weight: bot.unread ? .semibold : .medium)).foregroundStyle(Theme.text).lineLimit(1)
                    if bot.primary { Image(systemName: "star.fill").font(.system(size: 10)).foregroundStyle(Theme.muted).accessibilityLabel("Primary Bot") }
                    if !bot.label.isEmpty { LabelChip(text: bot.label) }
                    Spacer(minLength: 6)
                    Text(shortTime(bot.lastTs)).font(.tiny).foregroundStyle(Theme.muted)
                }
                HStack(spacing: 8) {
                    Text(bot.running ? "Working…" : (bot.preview.isEmpty ? "No messages yet" : bot.preview))
                        .font(.reading).foregroundStyle(bot.unread ? Theme.text : Theme.muted).lineLimit(1)
                    Spacer(minLength: 0)
                    if bot.attention {
                        Text("!").font(.system(size: 11, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                            .frame(width: 17, height: 17).background(Color(hex: "#e6b65c"), in: Circle())
                            .accessibilityLabel("Needs your OK")
                    } else if bot.unread {
                        Circle().fill(Theme.text).frame(width: 8, height: 8).accessibilityLabel("Unread")
                    }
                }
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

struct SettingsSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirm = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    VStack(spacing: 8) {
                        SectionLabel("Your Mac").padding(.leading, 4)
                        VStack(spacing: 0) {
                            // String(port), or the number is shown with a thousands separator ("8,797").
                            row("Address") { Text(verbatim: model.connection.map { "\($0.host), port \(String($0.port))" } ?? "").font(.reading).foregroundStyle(Theme.muted) }
                            Rectangle().fill(Theme.line).frame(height: 1)
                            row("Status") { StatusPill(text: model.online ? "Connected" : "Not reachable", tone: model.online ? .ok : .bad) }
                        }
                        .card(padding: 0)
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        SectionLabel("This phone").padding(.leading, 4)
                        Text("This phone can chat with your Bots and groups, answer approval cards, and create, set up, arrange or delete Bots, routines and Pages. Your keys, saved logins, and adding connected apps or channels stay on the Mac. It works while both are on the same Wi-Fi and KodeBots is running.")
                            .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                        Button("Unpair this phone") { confirm = true }.buttonStyle(PillButtonStyle(kind: .danger)).padding(.top, 2)
                    }
                }
                .padding(16)
            }
            .background(Theme.bg)
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.fontWeight(.medium) } }
            .confirmationDialog("Unpair this phone?", isPresented: $confirm, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) { model.unpair(); dismiss() }
            } message: { Text("You will need a new pairing code from the Mac to connect again. Also remove this phone under Settings, Phone on the Mac.") }
        }
        .tint(Theme.text)
    }

    private func row(_ label: String, @ViewBuilder value: () -> some View) -> some View {
        HStack(spacing: 12) {
            Text(label).font(.reading).foregroundStyle(Theme.text)
            Spacer(minLength: 8)
            value()
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }
}
