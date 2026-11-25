import AppKit
import WebKit

/// The one window: a web view on the local KodeBots, plus what a bare web view lacks
/// (confirm and prompt dialogs, the file picker, links that open in the browser, notifications).
final class MainWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    /// Where KodeBots listens on this Mac. `-ServerURL <url>` on the command line overrides it, for testing.
    private let home: URL = {
        if let text = UserDefaults.standard.string(forKey: "ServerURL"), let url = URL(string: text) { return url }
        return URL(string: "http://localhost:8787/")!
    }()
    private var web: WKWebView!
    private let offline = OfflineView()
    private let notifications = NotificationBridge()
    private var retry: Timer?
    private var background: NSKeyValueObservation?
    private var loadedOnce = false

    init() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "KodeBots"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 760, height: 520)
        window.tabbingMode = .disallowed
        super.init(window: window)
        window.delegate = self

        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(
            WKUserScript(source: NotificationBridge.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(notifications, name: NotificationBridge.channel)
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsMagnification = false
        let zoom = UserDefaults.standard.double(forKey: "PageZoom")
        if zoom > 0 { web.pageZoom = zoom }
        notifications.web = web
        notifications.onOpen = { [weak self] in self?.showWindow(nil); NSApp.activate(ignoringOtherApps: true) }

        let content = NSView(frame: window.contentLayoutRect)
        for view in [web!, offline] {
            view.frame = content.bounds
            view.autoresizingMask = [.width, .height]
            content.addSubview(view)
        }
        window.contentView = content
        // Nothing is shown until the page has loaded, so the window opens in the page's own colour, not white.
        web.isHidden = true
        offline.isHidden = true
        offline.onRetry = { [weak self] in self?.load() }

        applyChrome(Self.savedChrome ?? NSColor(srgbRed: 0x1c / 255, green: 0x1c / 255, blue: 0x1c / 255, alpha: 1))
        // The title bar takes the page's background colour, and follows it when the theme is switched.
        background = web.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] web, _ in
            guard let self, self.loadedOnce, self.offline.isHidden else { return }
            self.applyChrome(web.underPageBackgroundColor)
        }

        window.center()
        window.setFrameAutosaveName("Main")
        load()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    // MARK: Loading

    private func load() {
        retry?.invalidate()
        retry = nil
        web.load(URLRequest(url: home, timeoutInterval: 10))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadedOnce = true
        offline.isHidden = true
        web.isHidden = false
        applyChrome(web.underPageBackgroundColor)
        notifications.syncPermission()
        Diagnostics.reportIfAsked(web)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        // A link handed to the browser also ends up here, as a cancelled load. Only a failed connection counts.
        let failure = error as NSError
        guard failure.domain == NSURLErrorDomain, failure.code != NSURLErrorCancelled else { return }
        showOffline()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    /// KodeBots is not answering: say so, and keep trying quietly until it does.
    private func showOffline() {
        web.isHidden = true
        offline.isHidden = false
        window?.backgroundColor = .windowBackgroundColor
        window?.appearance = nil
        retry?.invalidate()
        retry = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in self?.load() }
    }

    private func isHome(_ url: URL) -> Bool {
        url.scheme == home.scheme && url.host == home.host && url.port == home.port
    }

    /// Only ordinary web and mail links leave the app. Links in a chat are written by a model, so anything
    /// else (files, other apps' own link types) is dropped instead of being handed to macOS to open.
    private func openInBrowser(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else { return }
        NSWorkspace.shared.open(url)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        guard let frame = navigationAction.targetFrame else {
            // A link that asks for a new tab or window.
            openInBrowser(url)
            decisionHandler(.cancel)
            return
        }
        if !frame.isMainFrame || isHome(url) || url.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            openInBrowser(url)
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { openInBrowser(url) }
        return nil
    }

    // MARK: Window look

    private static var savedChrome: NSColor? {
        guard let parts = UserDefaults.standard.array(forKey: "Chrome") as? [Double], parts.count == 3 else { return nil }
        return NSColor(srgbRed: parts[0], green: parts[1], blue: parts[2], alpha: 1)
    }

    private func applyChrome(_ color: NSColor?) {
        guard let window, let c = color?.usingColorSpace(.sRGB) else { return }
        window.backgroundColor = c
        let luminance = 0.2126 * c.redComponent + 0.7152 * c.greenComponent + 0.0722 * c.blueComponent
        window.appearance = NSAppearance(named: luminance < 0.5 ? .darkAqua : .aqua)
        UserDefaults.standard.set([Double(c.redComponent), Double(c.greenComponent), Double(c.blueComponent)], forKey: "Chrome")
    }

    // MARK: View menu

    @objc func reload(_ sender: Any?) {
        if loadedOnce && offline.isHidden { web.reloadFromOrigin() } else { load() }
    }
    @objc func zoomIn(_ sender: Any?) { setZoom(web.pageZoom + 0.1) }
    @objc func zoomOut(_ sender: Any?) { setZoom(web.pageZoom - 0.1) }
    @objc func zoomReset(_ sender: Any?) { setZoom(1) }

    private func setZoom(_ value: CGFloat) {
        let zoom = min(max(value, 0.5), 2)
        web.pageZoom = zoom
        UserDefaults.standard.set(Double(zoom), forKey: "PageZoom")
    }

    // MARK: Dialogs the page asks for

    /// "Remove Gmail? Its saved logins are deleted." becomes a bold question with the rest underneath.
    private func alert(_ text: String) -> NSAlert {
        let alert = NSAlert()
        if let end = text.range(of: #"[?.!]\s"#, options: .regularExpression) {
            alert.messageText = String(text[..<end.lowerBound]) + String(text[end.lowerBound...].prefix(1))
            alert.informativeText = String(text[end.upperBound...])
        } else {
            alert.messageText = text
        }
        return alert
    }

    private func present(_ alert: NSAlert, then: @escaping (NSApplication.ModalResponse) -> Void) {
        guard let window, window.isVisible else { then(alert.runModal()); return }
        alert.beginSheetModal(for: window, completionHandler: then)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let panel = alert(message)
        panel.addButton(withTitle: "OK")
        present(panel) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let panel = alert(message)
        panel.addButton(withTitle: "OK")
        panel.addButton(withTitle: "Cancel")
        present(panel) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let panel = alert(prompt)
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        panel.accessoryView = field
        panel.addButton(withTitle: "OK")
        panel.addButton(withTitle: "Cancel")
        panel.window.initialFirstResponder = field
        present(panel) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        guard let window, window.isVisible else { completionHandler(panel.runModal() == .OK ? panel.urls : nil); return }
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    // The microphone, for voice input. macOS still asks the person the first time.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let ours = frame.isMainFrame && origin.host == home.host && origin.port == (home.port ?? 80)
        decisionHandler(ours ? .grant : .deny)
    }
}

/// Shown instead of the page while KodeBots is not answering.
final class OfflineView: NSView {
    var onRetry: (() -> Void)?

    override init(frame: NSRect) {
        super.init(frame: frame)
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        let title = NSTextField(labelWithString: "KodeBots isn't running")
        title.font = .systemFont(ofSize: 20, weight: .semibold)
        let detail = NSTextField(wrappingLabelWithString:
            "KodeBots runs in the background on this Mac, and this window shows it. It will appear here as soon as it starts.\n\nTo start it, run scripts/login-item.sh on in the KodeBots folder.")
        detail.alignment = .center
        detail.textColor = .secondaryLabelColor
        let button = NSButton(title: "Try Again", target: self, action: #selector(retry))
        button.bezelStyle = .rounded
        button.keyEquivalent = "\r"

        let stack = NSStackView(views: [icon, title, detail, button])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.setCustomSpacing(18, after: icon)
        stack.setCustomSpacing(20, after: detail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 96),
            icon.heightAnchor.constraint(equalToConstant: 96),
            detail.widthAnchor.constraint(lessThanOrEqualToConstant: 420),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    @objc private func retry() { onRetry?() }
}

/// `KodeBots -Diagnose YES` prints what this web view offers the page, as one line of JSON, after the first load.
enum Diagnostics {
    private static var done = false

    static func reportIfAsked(_ web: WKWebView) {
        guard !done, UserDefaults.standard.bool(forKey: "Diagnose") else { return }
        done = true
        let probe = """
        JSON.stringify({
          title: document.title,
          theme: document.documentElement.dataset.theme || null,
          background: getComputedStyle(document.body).backgroundColor,
          secureContext: window.isSecureContext,
          notification: typeof Notification, notificationPermission: window.Notification ? Notification.permission : null,
          speechRecognition: typeof (window.SpeechRecognition || window.webkitSpeechRecognition),
          speechSynthesis: "speechSynthesis" in window,
          clipboardWrite: !!(navigator.clipboard && navigator.clipboard.writeText),
          bots: document.querySelectorAll(".sidebar nav > *").length
        })
        """
        web.evaluateJavaScript(probe) { result, error in
            print("DIAGNOSE " + ((result as? String) ?? "failed: \(error?.localizedDescription ?? "unknown")"))
            fflush(stdout)
        }
    }
}
