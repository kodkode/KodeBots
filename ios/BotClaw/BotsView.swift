import SwiftUI

func shortTime(_ ts: Double) -> String {
    guard ts > 0 else { return "" }
    let date = Date(timeIntervalSince1970: ts / 1000), calendar = Calendar.current
    if calendar.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
    if calendar.isDateInYesterday(date) { return "Yesterday" }
    return date.formatted(.dateTime.month(.defaultDigits).day())
}

struct BotsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showSettings = false
    @State private var path: [String] = []

    var body: some View {
        NavigationStack(path: $path) {
            List {
                ForEach(model.bots.filter { !$0.hidden }) { bot in
                    NavigationLink(value: bot.id) { BotRow(bot: bot) }
                }
                if model.bots.isEmpty {
                    Text(model.online ? "No Bots yet. Create one in KodeBots on your Mac." : "Connecting to your Mac…").foregroundStyle(.secondary)
                }
            }
            .listStyle(.plain)
            .navigationTitle("KodeBots")
            .navigationDestination(for: String.self) { ChatView(botId: $0) }
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Label(model.online ? "Connected" : "Offline", systemImage: "circle.fill")
                        .labelStyle(.iconOnly).font(.system(size: 9))
                        .foregroundStyle(model.online ? .green : .orange)
                        .accessibilityLabel(model.online ? "Connected to your Mac" : "Not connected to your Mac")
                }
                ToolbarItem(placement: .topBarTrailing) { Button { showSettings = true } label: { Image(systemName: "gearshape") }.accessibilityLabel("Settings") }
            }
            .refreshable { await model.refresh() }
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
}

struct BotRow: View {
    let bot: Bot
    var body: some View {
        HStack(spacing: 12) {
            ZStack(alignment: .bottomTrailing) {
                AvatarView(color: bot.color, shape: bot.shape, size: 44)
                if bot.running { Circle().fill(.green).frame(width: 11, height: 11).overlay(Circle().stroke(Color(.systemBackground), lineWidth: 2)) }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(bot.name).font(.body.weight(.semibold)).lineLimit(1)
                    if bot.primary { Image(systemName: "star.fill").font(.caption2).foregroundStyle(.yellow).accessibilityLabel("Primary Bot") }
                    if !bot.label.isEmpty { Text(bot.label).font(.caption2).padding(.horizontal, 5).padding(.vertical, 1).background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 4)) }
                    Spacer(minLength: 4)
                    if bot.attention {
                        Text("!").font(.caption2.weight(.bold)).frame(width: 17, height: 17).background(.orange, in: Circle()).foregroundStyle(.black).accessibilityLabel("Needs your OK")
                    } else if bot.unread {
                        Circle().fill(.blue).frame(width: 9, height: 9).accessibilityLabel("Unread")
                    } else {
                        Text(shortTime(bot.lastTs)).font(.caption).foregroundStyle(.secondary)
                    }
                }
                Text(bot.running ? "Working…" : (bot.preview.isEmpty ? "No messages yet" : bot.preview)).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .padding(.vertical, 2)
    }
}

struct SettingsSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var confirm = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Your Mac") {
                    LabeledContent("Address", value: model.connection.map { "\($0.host), port \($0.port)" } ?? "")
                    LabeledContent("Status", value: model.online ? "Connected" : "Not reachable")
                }
                Section {
                    Button("Unpair this phone", role: .destructive) { confirm = true }
                } footer: {
                    Text("This phone can see your Bots, chat with them, stop them and answer approval cards. Everything else, including keys, saved logins and settings, stays on the Mac. It works while both are on the same Wi-Fi and KodeBots is running.")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmationDialog("Unpair this phone?", isPresented: $confirm, titleVisibility: .visible) {
                Button("Unpair", role: .destructive) { model.unpair(); dismiss() }
            } message: { Text("You will need a new pairing code from the Mac to connect again. Also remove this phone under Settings, Phone on the Mac.") }
        }
    }
}
