import AppKit
import UserNotifications
import WebKit

/// Gives the page the browser's `Notification` (a web view has none), backed by macOS notifications,
/// so a Bot that has notifications switched on can still tell you it has finished.
final class NotificationBridge: NSObject, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    static let channel = "kodebots"
    weak var web: WKWebView?
    /// Called when a notification is clicked.
    var onOpen: (() -> Void)?
    /// Called when the page asks to print (a web view has no `window.print` of its own).
    var onPrint: (() -> Void)?

    /// Runs in the page before its own code. Covers what the page uses: the constructor with
    /// `body` and `tag`, `permission`, and `requestPermission()`.
    static let script = """
    (function () {
      var post = function (message) { window.webkit.messageHandlers.\(channel).postMessage(message); };
      var waiting = [];
      function Notification(title, options) {
        options = options || {};
        post({ type: "notify", title: String(title), body: String(options.body || ""), tag: String(options.tag || "") });
      }
      Notification.prototype.close = function () {};
      Notification.permission = "default";
      Notification.requestPermission = function (callback) {
        return new Promise(function (resolve) {
          waiting.push(function (answer) { if (callback) callback(answer); resolve(answer); });
          post({ type: "requestPermission" });
        });
      };
      Notification.__set = function (answer) {
        Notification.permission = answer;
        var done = waiting; waiting = [];
        done.forEach(function (f) { f(answer); });
      };
      window.Notification = Notification;
      window.print = function () { post({ type: "print" }); };
    })();
    """

    override init() {
        super.init()
        UNUserNotificationCenter.current().delegate = self
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any] else { return }
        switch body["type"] as? String {
        case "notify":
            let content = UNMutableNotificationContent()
            content.title = body["title"] as? String ?? "KodeBots"
            content.body = body["body"] as? String ?? ""
            content.sound = .default
            // A Bot's newer notification replaces its older one, as `tag` does in a browser.
            let tag = body["tag"] as? String ?? ""
            let request = UNNotificationRequest(identifier: tag.isEmpty ? UUID().uuidString : tag, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(request)
        case "requestPermission":
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { [weak self] _, _ in
                self?.syncPermission()
            }
        case "print":
            onPrint?()
        default:
            break
        }
    }

    /// Tell the page whether macOS currently lets this app show notifications.
    func syncPermission() {
        UNUserNotificationCenter.current().getNotificationSettings { [weak self] settings in
            let answer: String
            switch settings.authorizationStatus {
            case .authorized, .provisional: answer = "granted"
            case .denied: answer = "denied"
            default: answer = "default"
            }
            DispatchQueue.main.async {
                self?.web?.evaluateJavaScript("window.Notification && Notification.__set && Notification.__set('\(answer)')")
            }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        DispatchQueue.main.async { [weak self] in self?.onOpen?() }
        completionHandler()
    }
}
