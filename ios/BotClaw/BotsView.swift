import SwiftUI

func shortTime(_ ts: Double) -> String {
    guard ts > 0 else { return "" }
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(.dateTime.month(.defaultDigits).day())
}

/// Home: the app name, search and settings, then your Bots in the order the Mac sends them.
struct BotsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showSettings = false
    @State private var path: [String] = []
    @State private var searching = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool

    private var bots: [Bot] {
        let visible = model.bots.filter { !$0.hidden }
        let wanted = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !wanted.isEmpty else { return visible }
        return visible.filter { $0.name.lowercased().contains(wanted) || $0.label.lowercased().contains(wanted) || $0.preview.lowercased().contains(wanted) }
    }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(spacing: 2) {
                    ForEach(bots) { bot in
                        NavigationLink(value: bot.id) { BotRow(bot: bot) }.buttonStyle(RowButtonStyle())
                    }
                    if bots.isEmpty { emptyNote }
                }
                .padding(.horizontal, 8).padding(.bottom, 24)
            }
            .scrollDismissesKeyboard(.immediately)
            .safeAreaInset(edge: .top, spacing: 0) { header }
            .background(Theme.bg)
            .toolbar(.hidden, for: .navigationBar)
            .refreshable { await model.refresh() }
            .navigationDestination(for: String.self) { ChatView(botId: $0) }
            .sheet(isPresented: $showSettings) { SettingsSheet() }
            #if DEBUG
            // For automated checks: "-openBot <name>" opens that Bot's chat, "-openSettings 1" the settings sheet.
            .onChange(of: model.bots.count) {
                if path.isEmpty, let name = UserDefaults.standard.string(forKey: "openBot"), let bot = model.bots.first(where: { $0.name == name }) { path = [bot.id] }
                if UserDefaults.standard.bool(forKey: "openSettings") { showSettings = true }
            }
            #endif
        }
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
        let text = !query.isEmpty ? "No Bot matches “\(query)”."
            : model.online ? "No Bots yet. Create one in KodeBots on your Mac."
            : "Looking for your Mac…"
        Text(text).font(.reading).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity).padding(.top, 60).padding(.horizontal, 30)
    }
}

struct BotRow: View {
    let bot: Bot

    var body: some View {
        HStack(spacing: 13) {
            AvatarView(color: bot.color, shape: bot.shape, size: 48)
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
                        Text("This phone can see your Bots, chat with them, stop them and answer approval cards. Everything else, including keys, saved logins and settings, stays on the Mac. It works while both are on the same Wi-Fi and KodeBots is running.")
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
