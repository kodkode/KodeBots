import SwiftUI

/// What you had typed in each chat and not sent yet. Kept on this phone, per chat, so leaving a chat or the app
/// does not lose it.
enum Drafts {
    static func key(bot id: String) -> String { "draft.\(id)" }
    static func key(group id: String) -> String { "draft.g.\(id)" }
    static func load(_ key: String) -> String { UserDefaults.standard.string(forKey: key) ?? "" }
    static func save(_ key: String, _ text: String) {
        if text.isEmpty { UserDefaults.standard.removeObject(forKey: key) } else { UserDefaults.standard.set(String(text.prefix(20_000)), forKey: key) }
    }
}

/// Words put into a chat's message field from outside it: a link that carries a prompt, Siri, or "Add to chat"
/// on selected text. They are never sent for you. A chat that is open takes them at once; one that is not
/// finds them as its draft when it opens.
enum Prefill {
    static let arrived = Notification.Name("kodebots.prefill")
    /// `add`: put the words after what is already being written (what you shared yourself), where a link's words
    /// would be dropped.
    @MainActor static func put(_ text: String, into botId: String, quote: Bool = false, add: Bool = false) {
        let words = String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(add ? 20_000 : 4000))
        guard !words.isEmpty else { return }
        let key = Drafts.key(bot: botId), had = Drafts.load(key)
        let line = quote ? words.split(separator: "\n", omittingEmptySubsequences: false).map { "> " + $0 }.joined(separator: "\n") + "\n\n" : words
        let now = quote ? (had.isEmpty ? line : had + (had.hasSuffix("\n") ? "" : "\n") + line) : (had.isEmpty ? line : add ? had + "\n\n" + line : had)
        Drafts.save(key, now)
        NotificationCenter.default.post(name: arrived, object: nil, userInfo: ["botId": botId, "text": now])
    }
}

/// "Open in KodeBots" from the share sheet: what the sheet could not send itself arrives here. The words go into
/// the Bot's message field and the files wait to be attached by its chat. Nothing is sent for you.
enum Handoffs {
    static let arrived = Notification.Name("kodebots.handoff")
    @MainActor private static var waiting: [String: [ShareKit.Handoff.File]] = [:]
    @MainActor static func take() {
        guard let handoff = ShareKit.takeHandoff() else { return }
        let known = BotShelf.all
        guard let bot = known.first(where: { $0.id == handoff.bot }) ?? BotShelf.primary else { return }
        Prefill.put(handoff.text, into: bot.id, add: true)
        if !handoff.files.isEmpty { waiting[bot.id, default: []] += handoff.files }
        Push.shared.open = .chat(bot.id)
        NotificationCenter.default.post(name: arrived, object: nil, userInfo: ["botId": bot.id])
    }
    /// The files waiting for this Bot's chat, handed over once.
    @MainActor static func files(for botId: String) -> [ShareKit.Handoff.File] { waiting.removeValue(forKey: botId) ?? [] }
}

/// Small taps you feel: sending, a choice made, something pinned. Off in Settings turns them all off.
enum Haptics {
    static let key = "haptics"
    static var on: Bool { UserDefaults.standard.object(forKey: key) as? Bool ?? true }
    @MainActor static func tap() { if on { UIImpactFeedbackGenerator(style: .light).impactOccurred() } }
    @MainActor static func done() { if on { UINotificationFeedbackGenerator().notificationOccurred(.success) } }
    /// Something arrived or settled into place: softer than a tap.
    @MainActor static func soft() { if on { UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.7) } }
    /// Something did not go through.
    @MainActor static func warn() { if on { UINotificationFeedbackGenerator().notificationOccurred(.warning) } }
}
