import ActivityKit
import Foundation

/// The Live Activity for a Bot that is working when you leave the app: "Working", then "Needs your OK" or
/// "Finished", on the Lock Screen and in the Dynamic Island.
///  - It starts only when you leave the app while a Bot you just wrote to is still working.
///  - While the phone still hears the Mac it updates itself; after that the Mac updates it through Apple, if the
///    Mac can send notifications. If nothing is heard for 20 minutes it says so instead of claiming "Working".
///  - Coming back to the app ends it: what it said is on screen now.
@MainActor
enum LiveStatus {
    private static var current: Activity<BotActivityAttributes>?
    private static var tokenTask: Task<Void, Never>?

    static func leftApp(model: AppModel) {
        guard current == nil, ActivityAuthorizationInfo().areActivitiesEnabled,
              let id = model.lastSentTo, Date().timeIntervalSince(model.lastSentAt) < 2 * 3600,
              let bot = model.bots.first(where: { $0.id == id }), bot.running || bot.attention else { return }
        let state = BotActivityAttributes.ContentState(phase: bot.attention ? "needs" : "working", since: model.lastSentAt.timeIntervalSince1970)
        let attributes = BotActivityAttributes(botId: bot.id, botName: bot.name.trimmingCharacters(in: .whitespaces), color: bot.color)
        let made: Activity<BotActivityAttributes>
        do {
            made = try Activity.request(attributes: attributes, content: .init(state: state, staleDate: Date().addingTimeInterval(20 * 60)),
                                        pushType: model.macCanPush ? .token : nil)
        } catch { NSLog("KodeBots live activity: %@", String(describing: error)); return }
        current = made
        guard model.macCanPush else { return }
        tokenTask = Task {
            for await token in made.pushTokenUpdates {
                await model.activityAddress(token.map { String(format: "%02x", $0) }.joined(), bot: bot.id)
            }
        }
    }

    /// What the app itself hears while it lingers in the background.
    static func heard(botId: String, phase: String) {
        guard let activity = current, activity.attributes.botId == botId else { return }
        let state = BotActivityAttributes.ContentState(phase: phase, since: Date().timeIntervalSince1970)
        let over = phase != "working" && phase != "needs"
        Task {
            if over {
                await activity.end(.init(state: state, staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(10 * 60)))
            } else {
                await activity.update(.init(state: state, staleDate: Date().addingTimeInterval(20 * 60)))
            }
        }
        if over { current = nil; tokenTask?.cancel(); tokenTask = nil }
    }

    static func backInApp(model: AppModel) {
        tokenTask?.cancel(); tokenTask = nil
        current = nil
        let all = Activity<BotActivityAttributes>.activities
        guard !all.isEmpty else { return }
        Task {
            for activity in all { await activity.end(nil, dismissalPolicy: .immediate) }
            await model.activityAddress("", bot: "")
        }
    }
}
