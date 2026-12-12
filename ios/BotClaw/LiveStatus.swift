import ActivityKit
import UIKit

/// The Live Activity for a Bot that is working when you leave the app: "Working", then "Needs your OK" or
/// "Finished", on the Lock Screen and in the Dynamic Island.
///  - It starts only when you leave the app while a Bot you just wrote to is still working.
///  - While the phone still hears the Mac (about half a minute after you leave) it updates itself; after that the
///    Mac updates it through Apple, if the Mac can send notifications. If nothing is heard for 20 minutes (45
///    seconds when the Mac cannot reach it through Apple) it says so instead of claiming "Working".
///  - Coming back to the app ends it: what it said is on screen now.
@MainActor
enum LiveStatus {
    private static var current: Activity<BotActivityAttributes>?
    private static var tokenTask: Task<Void, Never>?
    /// The short while iOS lets the app go on after you leave it: long enough to hand the Mac the activity's
    /// address, and to keep hearing the Mac for a run that ends within half a minute.
    private static var lingering = UIBackgroundTaskIdentifier.invalid
    private static func linger() {
        guard lingering == .invalid else { return }
        lingering = UIApplication.shared.beginBackgroundTask(withName: "live activity") { MainActor.assumeIsolated { stopLingering() } } // iOS calls this on the main thread and wants the task ended before it returns
    }
    private static func stopLingering() {
        guard lingering != .invalid else { return }
        UIApplication.shared.endBackgroundTask(lingering); lingering = .invalid
    }
    /// How long an update may be believed. With the Mac able to reach the activity through Apple: 20 minutes.
    /// Without, the app itself is the only source, and iOS stops it within half a minute of leaving.
    private static func staleDate() -> Date { Date().addingTimeInterval(pushed ? 20 * 60 : 45) }
    private static var pushed = false

    static func leftApp(model: AppModel) {
        guard current == nil, ActivityAuthorizationInfo().areActivitiesEnabled,
              let id = model.lastSentTo, Date().timeIntervalSince(model.lastSentAt) < 2 * 3600,
              let bot = model.bots.first(where: { $0.id == id }), bot.running || bot.attention else { return }
        let state = BotActivityAttributes.ContentState(phase: bot.attention ? "needs" : "working", since: model.lastSentAt.timeIntervalSince1970)
        let attributes = BotActivityAttributes(botId: bot.id, botName: bot.name.trimmingCharacters(in: .whitespaces), color: bot.color)
        let made: Activity<BotActivityAttributes>
        pushed = model.macCanPush
        do {
            made = try Activity.request(attributes: attributes, content: .init(state: state, staleDate: staleDate()),
                                        pushType: pushed ? .token : nil)
        } catch { NSLog("KodeBots live activity: %@", String(describing: error)); return }
        current = made
        linger()
        guard pushed else { return }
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
                await activity.update(.init(state: state, staleDate: staleDate()))
            }
            if over { stopLingering() }
        }
        if over { current = nil; tokenTask?.cancel(); tokenTask = nil }
    }

    static func backInApp(model: AppModel) {
        tokenTask?.cancel(); tokenTask = nil
        current = nil
        stopLingering()
        let all = Activity<BotActivityAttributes>.activities
        guard !all.isEmpty else { return }
        Task {
            for activity in all { await activity.end(nil, dismissalPolicy: .immediate) }
            await model.activityAddress("", bot: "")
        }
    }
}
