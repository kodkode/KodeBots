import SwiftUI

/// What the Bot menu's "Rename", "Move to new section" and "Delete" are waiting on. One of these per screen.
@MainActor
final class BotDialogs: ObservableObject {
    @Published var renaming: Bot?
    @Published var sectioning: Bot?
    @Published var deleting: Bot?
    /// The Bot whose conversation is about to be started over.
    @Published var resetting: Bot?
    @Published var text = ""
}

/// The Bot menu, the same list as a right-click on the Mac: shown on a long press at home and under "…" in a chat.
struct BotMenuItems: View {
    @EnvironmentObject private var model: AppModel
    let bot: Bot
    @ObservedObject var dialogs: BotDialogs

    var body: some View {
        let sections = Set(model.bots.map(\.section).filter { !$0.isEmpty }).sorted()
        Button("New chat", systemImage: "square.and.pencil") { dialogs.resetting = bot }
        Button(bot.unread ? "Mark as read" : "Mark as unread", systemImage: bot.unread ? "envelope.open" : "envelope.badge") {
            Task { await model.call("POST", "/bots/\(bot.id)/\(bot.unread ? "read" : "unread")") }
        }
        Button(bot.pinned ? "Unpin" : "Pin", systemImage: bot.pinned ? "pin.slash" : "pin") { change(["pinned": !bot.pinned]) }
        if !bot.primary { Button("Make primary Bot", systemImage: "star") { Task { await model.makePrimary(bot) } } }
        Button("Rename", systemImage: "pencil") { dialogs.text = bot.name; dialogs.renaming = bot }
        Button("Duplicate", systemImage: "plus.square.on.square") { Task { await model.duplicate(bot) } }
        Divider()
        Menu("Move to section", systemImage: "folder") {
            ForEach(sections.filter { $0 != bot.section }, id: \.self) { name in
                Button(name) { change(["section": name, "pinned": false]) }
            }
            Button("New section…") { dialogs.text = ""; dialogs.sectioning = bot }
            if !bot.section.isEmpty { Button("Remove from \(bot.section)") { change(["section": ""]) } }
        }
        Button(bot.hidden ? "Show in list" : "Hide from list", systemImage: bot.hidden ? "eye" : "eye.slash") { change(["hidden": !bot.hidden]) }
        Divider()
        Button("Delete Bot…", systemImage: "trash", role: .destructive) { dialogs.deleting = bot }
    }

    private func change(_ changes: [String: Any]) { Task { await model.update(bot, changes) } }
}

extension View {
    /// The dialogs behind the Bot menu. `onDeleted` runs after a Bot is gone, for a screen that was showing it.
    func botDialogs(_ dialogs: BotDialogs, onDeleted: @escaping () -> Void = {}, onReset: @escaping () -> Void = {}) -> some View {
        modifier(BotDialogsModifier(dialogs: dialogs, onDeleted: onDeleted, onReset: onReset))
    }
}

private struct BotDialogsModifier: ViewModifier {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var dialogs: BotDialogs
    let onDeleted: () -> Void
    let onReset: () -> Void

    func body(content: Content) -> some View {
        content
            .alert("Start a new chat?", isPresented: Binding(get: { dialogs.resetting != nil }, set: { if !$0 { dialogs.resetting = nil } }), presenting: dialogs.resetting) { bot in
                Button("New chat") {
                    Task {
                        // Starting over cannot be undone either, so it gets the same check as deleting.
                        guard await Auth.confirm("Confirm starting a new chat with \(bot.name).") else { return }
                        await model.newChat(bot.id)
                        onReset()
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { bot in Text("\(bot.name) keeps its memory but starts fresh, without this conversation in mind. What is written here stays.") }
            .alert("Rename", isPresented: Binding(get: { dialogs.renaming != nil }, set: { if !$0 { dialogs.renaming = nil } }), presenting: dialogs.renaming) { bot in
                TextField("Bot name", text: $dialogs.text)
                Button("Save") {
                    let name = String(dialogs.text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
                    if !name.isEmpty { Task { await model.update(bot, ["name": name]) } }
                }
                Button("Cancel", role: .cancel) {}
            }
            .alert("New section", isPresented: Binding(get: { dialogs.sectioning != nil }, set: { if !$0 { dialogs.sectioning = nil } }), presenting: dialogs.sectioning) { bot in
                TextField("Section name", text: $dialogs.text)
                Button("Move") {
                    let name = String(dialogs.text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
                    if !name.isEmpty { Task { await model.update(bot, ["section": name, "pinned": false]) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { bot in Text("\(bot.name) moves into it.") }
            .alert(dialogs.deleting.map { "Delete \($0.name)?" } ?? "", isPresented: Binding(get: { dialogs.deleting != nil }, set: { if !$0 { dialogs.deleting = nil } }),
                   presenting: dialogs.deleting) { bot in
                Button("Delete Bot", role: .destructive) {
                    Task {
                        // Deleting cannot be undone, so the phone checks it is you first.
                        guard await Auth.confirm("Confirm deleting \(bot.name).") else { return }
                        // Leave the Bot's own screens first. Told that their Bot is gone while still open,
                        // they empty out and the phone is left on a blank page.
                        onDeleted()
                        await model.delete(bot)
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: { _ in Text("Its conversation, memory, routines and Pages are deleted. Files in the workspace stay.") }
    }
}
