import ActivityKit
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
