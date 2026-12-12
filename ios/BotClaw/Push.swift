import SwiftUI
import UserNotifications

/// Notifications that arrive while KodeBots is closed. The phone asks iOS for the address Apple reaches it
/// at and hands that to the Mac; the Mac asks Apple to deliver, and Apple wakes the phone. It works once
/// the Mac has a push key (scripts/push.sh on the Mac). Until then `Notifier` does what it can on its own.
///
/// A notification carries a Bot's name, a few fixed words and which chat to open. What the Bot wrote is
/// fetched from the Mac when the app opens, never sent through Apple.
@MainActor
final class Push: ObservableObject {
    static let shared = Push()
    /// Where Apple reaches this phone, once iOS has said. It can change, so it is asked for at every launch.
    @Published var address: String?
    /// The chat a tapped notification asks for, until the home screen has opened it.
    @Published var open: Route?

    /// Ask iOS for this phone's address. The answer arrives in the app delegate below.
    static func register() { UIApplication.shared.registerForRemoteNotifications() }
    static func stop() { UIApplication.shared.unregisterForRemoteNotifications() }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        if Notifier.wanted {
            application.registerForRemoteNotifications()
            // Asked again without a prompt: a phone that said yes before the icon's number existed gains it here.
            Task { _ = await Notifier.enable() }
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let address = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in Push.shared.address = address }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        // No address means no notifications while closed. `Notifier` still covers the moments the app is alive.
    }

    /// With the app in front, the screen already shows what happened: no banner on top of it.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        // A timer or alarm a Bot set is shown and heard also while the app is open; chat notices are not.
        notification.request.content.userInfo["botTimer"] != nil ? [.banner, .list, .sound] : []
    }

    /// A tap on a notification opens the chat it is about, also when the tap is what started the app.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let group = info["group"] as? String, bot = info["bot"] as? String
        await MainActor.run { Push.shared.open = group.map { .group($0) } ?? bot.map { .chat($0) } }
    }
}
