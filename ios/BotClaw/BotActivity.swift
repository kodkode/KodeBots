import ActivityKit
import AppIntents
import Foundation

/// A Bot's run, as the Lock Screen and Dynamic Island show it after you leave the app while it works.
/// Shared by the app (which starts and ends it) and the widget that draws it.
struct BotActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// working, needs (your OK), done, problem, stopped. The Mac sends only this word.
        var phase: String
        /// When this phase began, in seconds since 1970.
        var since: Double
    }
    var botId: String
    var botName: String
    /// The Bot's colour, as the hex text the Mac keeps ("#ff9500").
    var color: String
}

/// Dictation started from Siri or a shortcut, without the app on screen: what was heard so far, and buttons to
/// send it or cancel.
struct DictationActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// listening, ready (it stopped listening; not sent yet), sending, sent, cancelled, problem.
        var phase: String
        /// What was heard so far; for "problem", what went wrong.
        var heard: String
    }
    var botId: String
    var botName: String
    var color: String
}

/// What the buttons on these Live Activities do. iOS runs a Live Activity's buttons inside the app, not inside the
/// widget that draws them, so the app fills these in as it starts (BotClawApp) and the widget leaves them empty.
@MainActor
enum ActivityButtons {
    static var sendDictation: () async -> Void = {}
    static var cancelDictation: () async -> Void = {}
}

struct SendDictationIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Send Dictation"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityButtons.sendDictation(); return .result() }
}

struct CancelDictationIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Cancel Dictation"
    static let isDiscoverable = false
    func perform() async throws -> some IntentResult { await ActivityButtons.cancelDictation(); return .result() }
}
