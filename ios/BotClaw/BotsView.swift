import SwiftUI

func shortTime(_ ts: Double) -> String {
    guard ts > 0 else { return "" }
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    // Within the last week the day's name, as in the reference ("Tuesday"); older than that, the date.
    if date > calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: .now)) ?? .now { return date.formatted(.dateTime.weekday(.wide)) }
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
                LazyVStack(spacing: 0) {
                    if !wanted.isEmpty {
                        ForEach(matches) { row($0) }
                        if matches.isEmpty { emptyNote }
                    } else {
                        if !pinned.isEmpty { tiles }
                        ForEach(model.groups) { group in
                            NavigationLink(value: Route.group(group.id)) { GroupRow(group: group) }.buttonStyle(RowButtonStyle())
                        }
                        ForEach(loose) { row($0) }
                        ForEach(sections, id: \.name) { section in
                            SectionLabel(section.name).padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 2)
                            ForEach(section.bots) { row($0) }
                        }
                        if !hidden.isEmpty {
                            Button { withAnimation(.snappy(duration: 0.2)) { showHidden.toggle() } } label: {
                                HStack(spacing: 6) {
                                    SectionLabel("Hidden Bots · \(hidden.count)")
                                    Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.trim)
                                        .rotationEffect(.degrees(showHidden ? 90 : 0))
                                }
                                .padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 2).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            if showHidden { ForEach(hidden) { row($0) } }
                        }
                        if model.bots.isEmpty { emptyNote }
                    }
                }
                .padding(.bottom, 24)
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
            // A tapped notification: go to its chat, from wherever the app was.
            .onReceive(Push.shared.$open) { route in
                guard let route else { return }
                showSettings = false; newBot = false; newGroup = false
                nav.path = [route]
                Push.shared.open = nil
            }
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

    /// Pinned Bots: large faces three to a row with the name underneath, as at the top of the reference's home.
    private var tiles: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 3), spacing: 14) {
            ForEach(pinned) { bot in
                NavigationLink(value: Route.chat(bot.id)) {
                    VStack(spacing: 10) {
                        BotAvatar(bot: bot, size: 96).overlay(alignment: .bottomTrailing) { BotMark(bot: bot, large: true) }
                        Text(bot.name).font(.system(.subheadline, weight: bot.unread ? .semibold : .regular))
                            .foregroundStyle(bot.unread ? Theme.text : Theme.muted).lineLimit(1).frame(maxWidth: .infinity)
                    }
                    .padding(.vertical, 6).contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle())
                .contextMenu { BotMenuItems(bot: bot, dialogs: dialogs) }
                .accessibilityLabel(bot.name)
            }
        }
        .padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 12)
    }

    /// No title: a round button for you and your Mac at the left, search and "+" floating at the right.
    private var header: some View {
        VStack(spacing: 12) {
            HStack(spacing: 6) {
                Button { showSettings = true } label: { ProfileFace(online: model.online) }
                    .accessibilityLabel(model.online ? "Settings. Connected to your Mac" : "Settings. Looking for your Mac")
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
            }
            if searching {
                HStack(spacing: 10) {
                    Image(systemName: "magnifyingglass").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.muted)
                    TextField("Search Bots", text: $query).focused($searchFocused).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.search).font(.callout)
                }
                .padding(.horizontal, 16).frame(height: 46)
                .background(Capsule().fill(Theme.float).floatShadow())
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 10)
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

/// The round button at the top left, as in the reference: your picture in a white ring. With no picture chosen
/// (Settings) it is a plain grey person. A small amber dot appears only while your Mac cannot be reached.
struct ProfileFace: View {
    let online: Bool
    var size: CGFloat = 46
    @AppStorage(ProfilePicture.key) private var stamp = 0.0

    var body: some View {
        Group {
            if let picture = ProfilePicture.load(stamp) {
                Image(uiImage: picture).resizable().scaledToFill()
            } else {
                ZStack {
                    Theme.raised
                    Image(systemName: "person.fill").font(.system(size: size * 0.46)).foregroundStyle(Theme.trim).offset(y: size * 0.05)
                }
            }
        }
        .frame(width: size - 5, height: size - 5).clipShape(Circle())
        .frame(width: size, height: size).background(Circle().fill(Theme.float).floatShadow())
        .overlay(alignment: .bottomTrailing) {
            if !online {
                Circle().fill(Color(hex: "#e6a23c")).frame(width: 12, height: 12).overlay(Circle().stroke(Theme.bg, lineWidth: 2.5))
            }
        }
        .frame(minWidth: 46, minHeight: 46)
    }
}

/// Your own picture for the corner of the home screen. It stays on this phone.
enum ProfilePicture {
    static let key = "profilePictureStamp"
    private static var file: URL { FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("profile.jpg") }
    private static var cache: (stamp: Double, image: UIImage?)?

    static func load(_ stamp: Double) -> UIImage? {
        guard stamp > 0 else { return nil }
        if let cache, cache.stamp == stamp { return cache.image }
        let image = UIImage(contentsOfFile: file.path)
        cache = (stamp, image)
        return image
    }
    static func save(_ jpeg: Data) {
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? jpeg.write(to: file, options: .atomic)
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: key)
    }
    static func clear() { try? FileManager.default.removeItem(at: file); UserDefaults.standard.set(0.0, forKey: key) }
}

/// The mark at the corner of a Bot's face: needs your answer, working, or the primary Bot's star.
struct BotMark: View {
    let bot: Bot
    var large = false
    /// On a list row a waiting card is shown at the right of the row, so the corner keeps to working and the star.
    var showAttention = true
    var body: some View {
        let size: CGFloat = large ? 24 : 15
        if bot.attention, showAttention {
            Text("!").font(.system(size: size * 0.6, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                .frame(width: size, height: size).background(Color(hex: "#f2b84b"), in: Circle())
                .overlay(Circle().stroke(Theme.bg, lineWidth: large ? 3 : 2.5)).accessibilityLabel("Needs your OK")
        } else if bot.running {
            Circle().fill(Theme.working).frame(width: size - (large ? 6 : 2), height: size - (large ? 6 : 2))
                .overlay(Circle().stroke(Theme.bg, lineWidth: large ? 3 : 2.5)).accessibilityLabel("Working")
        } else if bot.primary {
            Image(systemName: "star.fill").font(.system(size: size * 0.5, weight: .bold)).foregroundStyle(.white)
                .frame(width: size, height: size).background(Theme.star, in: Circle())
                .overlay(Circle().stroke(Theme.bg, lineWidth: large ? 3 : 2)).accessibilityLabel("Primary Bot")
        }
    }
}

/// The text side of a row on home: name and time on one line, the latest message and a dot on the next.
/// Sizes are measured from the reference (see DESIGN.md).
private struct RowText: View {
    let name: String
    var label = ""
    let time: Double
    let preview: String
    let unread: Bool
    let attention: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text(name).font(.system(.title3, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                if !label.isEmpty { LabelChip(text: label) }
                Spacer(minLength: 6)
                Text(shortTime(time)).font(.callout).foregroundStyle(Theme.faint).lineLimit(1).layoutPriority(1)
            }
            HStack(spacing: 10) {
                Text(preview).font(.body).foregroundStyle(Theme.muted).lineLimit(1)
                Spacer(minLength: 0)
                if attention {
                    Text("!").font(.system(size: 11, weight: .bold)).foregroundStyle(Color(hex: "#1a1a1a"))
                        .frame(width: 17, height: 17).background(Color(hex: "#f2b84b"), in: Circle())
                        .accessibilityLabel("Needs your OK")
                } else if unread {
                    Circle().fill(Theme.unread).frame(width: 10, height: 10).accessibilityLabel("Unread")
                }
            }
        }
    }
}

/// A group chat in the list: its first two Bots' faces, its name and the latest line.
struct GroupRow: View {
    @EnvironmentObject private var model: AppModel
    let group: GroupChat

    var body: some View {
        let faces = group.memberIds.prefix(2).compactMap { id in model.bots.first { $0.id == id } }
        HStack(spacing: 16) {
            ZStack {
                ForEach(Array(faces.enumerated()), id: \.element.id) { index, bot in
                    BotAvatar(bot: bot, size: 30)
                        .offset(x: index == 0 ? -8 : 8, y: index == 0 ? -7 : 7)
                }
            }
            .frame(width: 48, height: 48)
            RowText(name: group.name, time: group.lastTs,
                    preview: group.running ? "Working…" : (group.preview.isEmpty ? "\(group.memberIds.count) Bots" : group.preview),
                    unread: group.unread, attention: false)
        }
        .padding(.horizontal, 22).padding(.vertical, 18)
        .contentShape(Rectangle())
    }
}

struct BotRow: View {
    let bot: Bot

    var body: some View {
        HStack(spacing: 17) {
            BotAvatar(bot: bot, size: 48)
                .overlay(alignment: .bottomTrailing) { BotMark(bot: bot, showAttention: false).offset(x: 2, y: 2) }
            RowText(name: bot.name, label: bot.label, time: bot.lastTs,
                    preview: bot.running ? "Working…" : (bot.preview.isEmpty ? "No messages yet" : bot.preview),
                    unread: bot.unread, attention: bot.attention)
        }
        .padding(.horizontal, 22).padding(.vertical, 18)
        .contentShape(Rectangle())
    }
}

