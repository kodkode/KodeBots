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
    /// What the chats and Pages hold for the current search, asked of the Mac a moment after typing stops.
    @State private var found: SearchReport?
    /// Which kind of thing the search shows.
    @State private var scope = Scope.all
    private enum Scope: String, CaseIterable, Identifiable {
        case all = "All", messages = "Messages", bots = "Bots", groups = "Group chats", pages = "Pages", files = "Files", routines = "Routines"
        var id: String { rawValue }
    }
    private func shows(_ wanted: Scope) -> Bool { scope == .all || scope == wanted }
    private var groupMatches: [GroupChat] { model.groups.filter { $0.name.lowercased().contains(wanted) || $0.preview.lowercased().contains(wanted) } }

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
                    // Only once there are Bots to show: before that, the placeholders already say it.
                    if !model.bots.isEmpty { ConnectionBanner() }
                    if !wanted.isEmpty {
                        if shows(.bots) { ForEach(matches) { row($0) } }
                        if shows(.groups) {
                            ForEach(groupMatches) { group in
                                NavigationLink(value: Route.group(group.id)) { GroupRow(group: group) }.buttonStyle(RowButtonStyle())
                            }
                        }
                        if let found, found.q.lowercased() == wanted {
                            if shows(.messages), !found.messages.isEmpty {
                                SectionLabel("In chats").frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 2)
                                ForEach(found.messages) { hit in
                                    NavigationLink(value: hit.groupId.isEmpty ? Route.chat(hit.botId) : Route.group(hit.groupId)) { messageHit(hit) }
                                        .buttonStyle(RowButtonStyle())
                                }
                            }
                            if shows(.pages), !found.pages.isEmpty {
                                SectionLabel("In Pages").frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 2)
                                ForEach(found.pages) { hit in
                                    NavigationLink(value: Route.page(bot: hit.botId, id: hit.id)) { pageHit(hit) }
                                        .buttonStyle(RowButtonStyle())
                                }
                            }
                            if shows(.routines), !found.routines.isEmpty {
                                SectionLabel("Routines").frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 2)
                                ForEach(found.routines) { hit in
                                    NavigationLink(value: Route.routine(bot: hit.botId, id: hit.id)) {
                                        FoundRow(face: nil, symbol: "clock", title: hit.name, detail: model.bots.first { $0.id == hit.botId }?.name ?? "", snippet: hit.snippet, needle: wanted)
                                    }
                                    .buttonStyle(RowButtonStyle())
                                }
                            }
                            if shows(.files), !found.files.isEmpty {
                                SectionLabel("Files").frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 24).padding(.top, 14).padding(.bottom, 2)
                                ForEach(found.files) { hit in
                                    NavigationLink(value: Route.file(hit.path)) {
                                        FoundRow(face: nil, symbol: FileCard.symbol(for: hit.path), title: FileView.shortName(hit.path),
                                                 detail: (model.bots.first { $0.id == hit.botId }?.name ?? "") + " · " + shortTime(hit.ts), snippet: hit.path, needle: wanted)
                                    }
                                    .buttonStyle(RowButtonStyle())
                                }
                            }
                            if nothingFound(found) { emptyNote }
                        } else if matches.isEmpty, groupMatches.isEmpty {
                            Text(wanted.count < 2 ? "No Bot matches “\(query)”." : "Searching…").font(.reading).foregroundStyle(Theme.muted)
                                .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 30)
                        }
                    } else {
                        if !model.bots.isEmpty {
                            NavigationLink(value: Route.today) { TodayRow(waiting: model.bots.filter(\.attention).count, stopped: model.held != nil) }.buttonStyle(RowButtonStyle())
                        }
                        if !pinned.isEmpty { tiles }
                        ForEach(model.groups) { group in
                            NavigationLink(value: Route.group(group.id)) { GroupRow(group: group) }.buttonStyle(RowButtonStyle())
                                .contextMenu {
                                    Button(group.unread ? "Mark as read" : "Mark as unread", systemImage: group.unread ? "envelope.open" : "envelope.badge") {
                                        Task { await model.call("POST", "/groups/\(group.id)/\(group.unread ? "read" : "unread")") }
                                    }
                                }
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
                        // Nothing to show yet and the Mac not reached: moving placeholders, not a bare line of text.
                        if model.bots.isEmpty { if model.online { emptyNote } else { ReachingMac() } }
                    }
                }
                .padding(.bottom, 24)
                // A Bot that moves up the list, starts working or gets a new message does so in one smooth motion.
                .animation(.snappy(duration: 0.3), value: model.bots)
                .animation(.snappy(duration: 0.3), value: model.groups)
            }
            .scrollDismissesKeyboard(.immediately)
            .task(id: wanted) {
                // Wait for typing to pause; a newer search cancels this one, so a late answer never replaces a newer one.
                guard wanted.count >= 2 else { found = nil; return }
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, let q = wanted.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))) else { return }
                let result = await model.fetch("/search?q=\(q)", as: SearchReport.self)
                if !Task.isCancelled { found = result }
            }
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
                case .pageVersions(let bot, let page): PageVersionsView(botId: bot, pageId: page)
                case .pageVersion(let bot, let page, let id): PageVersionView(botId: bot, pageId: page, versionId: id)
                case .group(let id): GroupChatView(groupId: id)
                case .today: TodayView()
                case .record: RecordView()
                case .allowed: AllowedView()
                case .computer(let id): ComputerView(botId: id)
                case .folder(let path): FolderView(path: path)
                case .file(let path): FileView(path: path)
                case .library(let id): LibraryView(botId: id)
                }
            }
            .sheet(isPresented: $showSettings) { SettingsSheet().toasts() }
            .sheet(isPresented: $newBot) { NewBotSheet(createdTeam: { id in nav.path = [.group(id)] }) { id in nav.path = [.chat(id)] }.toasts() }
            .sheet(isPresented: $newGroup) { NewGroupSheet { id in nav.path = [.group(id)] }.toasts() }
            .botDialogs(dialogs)
            // A tapped notification: go to its chat, from wherever the app was.
            .onReceive(Push.shared.$open) { route in
                guard let route else { return }
                showSettings = false; newBot = false; newGroup = false
                nav.path = [route]
                Push.shared.open = nil
            }
            // Siri or a shortcut asked to talk or dictate to a Bot: go to its chat, which starts it.
            .onReceive(Launch.shared.$action) { action in
                guard let action else { return }
                let id = Launch.shared.botId(of: action)
                guard model.bots.contains(where: { $0.id == id }) else { if !model.bots.isEmpty { Launch.shared.action = nil }; return }
                showSettings = false; newBot = false; newGroup = false
                if nav.path != [.chat(id)] { nav.path = [.chat(id)] }
            }
            #if DEBUG
            // For automated checks: "-openBot <name>" opens that Bot's chat, "-openSettings 1" the settings sheet.
            // "-openScreen today|record|allowed|library|computer|routine|group|newBot|newGroup|search" opens that screen (for the
            // named Bot where it needs one).
            .onChange(of: model.bots.count, initial: true) {
                let d = UserDefaults.standard
                if nav.path.isEmpty, let name = d.string(forKey: "openBot"), let bot = model.bots.first(where: { $0.name == name }) {
                    // "-openDetails 1" goes on to that Bot's details.
                    switch d.string(forKey: "openScreen") ?? "" {
                    case "library": nav.path = [.library(bot.id)]
                    case "computer": nav.path = [.computer(bot.id)]
                    case "routine": nav.path = [.routine(bot: bot.id, id: nil)]
                    default: nav.path = d.bool(forKey: "openDetails") ? [.chat(bot.id), .details(bot.id)] : [.chat(bot.id)]
                    }
                }
                if nav.path.isEmpty, !model.bots.isEmpty {
                    switch d.string(forKey: "openScreen") ?? "" {
                    case "today": nav.path = [.today]
                    case "record": nav.path = [.today, .record]
                    case "allowed": nav.path = [.today, .allowed]
                    case "group": if let group = model.groups.first { nav.path = [.group(group.id)] }
                    case "newBot": newBot = true
                    case "newGroup": newGroup = true
                    case "search": searching = true; query = d.string(forKey: "openQuery") ?? "a"
                    default: break
                    }
                }
                if d.bool(forKey: "openSettings") { showSettings = true }
                // "-demoToast 1" shows the short confirmation that Copy and the like give.
                if d.bool(forKey: "demoToast"), !model.bots.isEmpty { model.confirm("Copied") }
            }
            #endif
        }
        .environmentObject(nav)
    }

    /// True when the search, in the scope chosen, has nothing to show.
    private func nothingFound(_ found: SearchReport) -> Bool {
        !((shows(.bots) && !matches.isEmpty) || (shows(.groups) && !groupMatches.isEmpty) || (shows(.messages) && !found.messages.isEmpty)
          || (shows(.pages) && !found.pages.isEmpty) || (shows(.routines) && !found.routines.isEmpty) || (shows(.files) && !found.files.isEmpty))
    }

    /// A message a search found: where it was said, who said it and when, then the words around the match.
    private func messageHit(_ hit: SearchReport.Message) -> some View {
        let bot = model.bots.first { $0.id == hit.botId }
        let place = hit.groupId.isEmpty ? (bot?.name ?? "Deleted Bot") : (model.groups.first { $0.id == hit.groupId }?.name ?? "Group chat")
        let who = hit.kind == "user" ? "You" : hit.kind == "handoff" ? "Between Bots" : (bot?.name ?? "")
        return FoundRow(face: bot, title: place, detail: (who == place ? "" : who + " · ") + shortTime(hit.ts), snippet: hit.snippet, needle: wanted)
    }
    private func pageHit(_ hit: SearchReport.PageHit) -> some View {
        FoundRow(face: nil, title: hit.title, detail: (model.bots.first { $0.id == hit.botId }?.name ?? "") + " · " + shortTime(hit.updated), snippet: hit.snippet, needle: wanted)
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
                    .buttonStyle(PressStyle())
                    .accessibilityLabel(model.online ? "Settings. Connected to your Mac" : "Settings. Looking for your Mac")
                Spacer(minLength: 8)
                Button {
                    withAnimation(.snappy(duration: 0.2)) { searching.toggle() }
                    if searching { searchFocused = true } else { query = ""; scope = .all }
                } label: { RoundIcon(symbol: searching ? "xmark" : "magnifyingglass").contentTransition(.symbolEffect(.replace)) }
                    .buttonStyle(PressStyle())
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
                    TextField("Search", text: $query).focused($searchFocused).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .submitLabel(.search).font(.callout)
                }
                .padding(.horizontal, 16).frame(height: 46)
                .background(Capsule().fill(Theme.float).floatShadow())
                .transition(.move(edge: .top).combined(with: .opacity))
                if !wanted.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(Scope.allCases) { choice in
                                Button { scope = choice } label: {
                                    Text(choice.rawValue).font(.system(.footnote, weight: .medium))
                                        .foregroundStyle(scope == choice ? Theme.onSolid : Theme.text)
                                        .padding(.horizontal, 13).padding(.vertical, 7)
                                        .background(scope == choice ? Theme.solid : Theme.surface, in: Capsule())
                                }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(scope == choice ? .isSelected : [])
                            }
                        }
                        .padding(.horizontal, 20)
                    }
                    .padding(.horizontal, -20)
                }
            }
        }
        .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 10)
        .background(Theme.bg)
    }

    @ViewBuilder private var emptyNote: some View {
        let text = !wanted.isEmpty ? "Nothing matches “\(query)”."
            : model.online ? "No Bots yet. Tap + to create your first one."
            : "Looking for your Mac…"
        Text(text).font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 30)
    }
}

/// Shown on the home screen while the Mac has not been reached and there is nothing kept from last time: rows in
/// the shape of the Bots to come, softly pulsing one after another. If it takes more than a moment, a line says
/// what the app is waiting for. The rows hold still when Reduce Motion is on.
struct ReachingMac: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var lit = false
    @State private var slow = false

    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<5, id: \.self) { n in
                HStack(spacing: 17) {
                    Circle().fill(Theme.raised).frame(width: 48, height: 48)
                    VStack(alignment: .leading, spacing: 9) {
                        Capsule().fill(Theme.raised).frame(width: CGFloat([120, 90, 140, 100, 115][n]), height: 13)
                        Capsule().fill(Theme.surface).frame(width: CGFloat([210, 170, 230, 150, 190][n]), height: 11)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 22).padding(.vertical, 18)
                .opacity(lit ? 1 : 0.45)
                .animation(still ? nil : .easeInOut(duration: 0.8).repeatForever(autoreverses: true).delay(Double(n) * 0.12), value: lit)
            }
            if slow {
                Text("Looking for your Mac…").font(.reading).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity).padding(.top, 18).padding(.horizontal, 30)
                    .transition(.opacity)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Looking for your Mac")
        .onAppear { if !still { lit = true } }
        .task {
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { withAnimation(.easeOut(duration: 0.3)) { slow = true } }
        }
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
    @AppStorage private var draft: String
    init(group: GroupChat) {
        self.group = group
        _draft = AppStorage(wrappedValue: "", Drafts.key(group: group.id))
    }

    var body: some View {
        let asks = model.bots.contains { $0.running && $0.attention && group.memberIds.contains($0.id) }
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
                    preview: group.running ? (asks ? "Needs your OK" : "Working…") : !draft.isEmpty ? "Draft: \(draft)" : (group.preview.isEmpty ? "\(group.memberIds.count) Bots" : group.preview),
                    unread: group.unread, attention: false)
        }
        .padding(.horizontal, 22).padding(.vertical, 18)
        .contentShape(Rectangle())
    }
}

struct BotRow: View {
    let bot: Bot
    /// Something typed in this chat and not sent yet shows in place of the latest message.
    @AppStorage private var draft: String
    init(bot: Bot) {
        self.bot = bot
        _draft = AppStorage(wrappedValue: "", Drafts.key(bot: bot.id))
    }

    var body: some View {
        HStack(spacing: 17) {
            BotAvatar(bot: bot, size: 48)
                .overlay(alignment: .bottomTrailing) { BotMark(bot: bot, showAttention: false).offset(x: 2, y: 2) }
            RowText(name: bot.name, label: bot.label, time: bot.lastTs,
                    preview: bot.attention ? "Needs your OK" : bot.running ? "Working…" : !draft.isEmpty ? "Draft: \(draft)" : (bot.preview.isEmpty ? "No messages yet" : bot.preview),
                    unread: bot.unread, attention: bot.attention)
        }
        .padding(.horizontal, 22).padding(.vertical, 18)
        .contentShape(Rectangle())
    }
}


/// A search result: a face (or a page icon), where and when, and the found words in bold within their sentence.
struct FoundRow: View {
    let face: Bot?
    var symbol = "doc.text"
    let title: String
    let detail: String
    let snippet: String
    let needle: String

    private var marked: Text {
        guard let range = snippet.range(of: needle, options: [.caseInsensitive, .diacriticInsensitive]) else { return Text(snippet) }
        return Text(snippet[..<range.lowerBound]) + Text(snippet[range]).fontWeight(.semibold).foregroundStyle(Theme.text) + Text(snippet[range.upperBound...])
    }

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            if let face { BotAvatar(bot: face, size: 36) } else {
                Image(systemName: symbol).font(.system(size: 16, weight: .medium)).foregroundStyle(Theme.muted)
                    .frame(width: 36, height: 36).background(Theme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Text(title).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text).lineLimit(1).layoutPriority(1)
                    Text(detail).font(.footnote).foregroundStyle(Theme.faint).lineLimit(1)
                    Spacer(minLength: 0)
                }
                marked.font(.small).foregroundStyle(Theme.muted).lineLimit(3).multilineTextAlignment(.leading)
            }
        }
        .padding(.horizontal, 22).padding(.vertical, 12)
        .contentShape(Rectangle())
    }
}
