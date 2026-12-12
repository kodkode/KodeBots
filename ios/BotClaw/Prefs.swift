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

/// How voice chat sounds and listens, chosen in the voice bar. The same choices as on the Mac.
enum VoicePrefs {
    static let voiceKey = "voice.name", speedKey = "voice.speed", languageKey = "voice.language"
    static let voices: [(id: String, name: String)] = [("af_heart", "Heart"), ("af_bella", "Bella"), ("af_nicole", "Nicole"), ("af_sarah", "Sarah"),
                                                        ("am_michael", "Michael"), ("am_fenrir", "Fenrir"), ("bf_emma", "Emma (British)"), ("bm_george", "George (British)")]
    static let speeds: [(value: Double, name: String)] = [(0.8, "Slower"), (1.0, "Normal"), (1.15, "Faster"), (1.3, "Fastest")]
    struct Value { var voice: String; var speed: Double; var language: String }
    static var current: Value {
        let d = UserDefaults.standard
        let voice = d.string(forKey: voiceKey) ?? ""
        let speed = d.double(forKey: speedKey)
        let language = d.string(forKey: languageKey) ?? ""
        return Value(voice: voices.contains { $0.id == voice } ? voice : "af_heart", speed: speed >= 0.7 && speed <= 1.5 ? speed : 1,
                     language: language == "he" || language == "en" ? language : "")
    }
}

/// Small taps you feel: sending, a choice made, something pinned. Off in Settings turns them all off.
enum Haptics {
    static let key = "haptics"
    static var on: Bool { UserDefaults.standard.object(forKey: key) as? Bool ?? true }
    @MainActor static func tap() { if on { UIImpactFeedbackGenerator(style: .light).impactOccurred() } }
    @MainActor static func done() { if on { UINotificationFeedbackGenerator().notificationOccurred(.success) } }
}
