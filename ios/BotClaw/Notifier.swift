import SwiftUI
import UserNotifications

/// Notifications made on this phone itself, for when the Mac has no push key: they can appear only while
/// KodeBots is still running, which is a short while after you leave it. Once the Mac can reach this phone
/// through Apple (see Push.swift), it does the telling and this stays quiet, so nothing arrives twice.
enum Notifier {
    static let key = "notifyOnPhone"
    static var wanted: Bool { UserDefaults.standard.bool(forKey: key) }

    /// Ask iOS for permission. Returns whether notifications may be shown.
    static func enable() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    /// The red number on the app's icon: how many chats have something new or are waiting for you. The Mac
    /// sets it with each notification; the app corrects it whenever it has fresh news from the Mac.
    static func badge(_ count: Int) {
        UNUserNotificationCenter.current().setBadgeCount(wanted ? count : 0) { _ in }
    }

    /// Called for every chat item that arrives. Speaks up only when the app is not in front, the Bot's own
    /// Notifications switch is on, and the item is one you would want to know about.
    @MainActor static func consider(_ item: ChatItem, bot: Bot?, toldByMac: Bool) {
        guard wanted, !toldByMac, let bot, bot.notifications, UIApplication.shared.applicationState != .active else { return }
        let body: String
        switch item.kind {
        case "approval" where item.status == "pending": body = "Needs your OK to \(item.title ?? "continue")."
        case "secure_form" where item.status == "pending": body = "Is waiting for you to sign in to \(item.site ?? "a site")."
        case "assistant":
            let text = (item.text ?? "").replacingOccurrences(of: "[*_`#>]", with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, !bot.running else { return }
            body = String(text.prefix(160))
        case "error": body = String((item.text ?? "Something went wrong.").prefix(160))
        default: return
        }
        let content = UNMutableNotificationContent()
        content.title = bot.name
        content.body = body
        content.sound = .default
        content.threadIdentifier = bot.id
        content.userInfo = ["bot": bot.id]   // a tap opens this chat (see Push.swift)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: item.id, content: content, trigger: nil))
    }
}

/// How the app looks on this phone. The Mac has its own setting.
enum Appearance: String, CaseIterable {
    case system = "System", light = "Light", dark = "Dark"
    static let key = "appearance"
    var scheme: ColorScheme? { self == .light ? .light : self == .dark ? .dark : nil }
}
