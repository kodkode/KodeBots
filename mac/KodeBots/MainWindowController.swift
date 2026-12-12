import AppKit
import Network
import UniformTypeIdentifiers
import WebKit

/// The one window: a web view on the local KodeBots (or on another Mac's, once paired with it), plus what a
/// bare web view lacks (confirm and prompt dialogs, the file picker, links that open in the browser, notifications).
final class MainWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, NSMenuItemValidation {
    /// Where KodeBots listens on this Mac. `-ServerURL <url>` on the command line overrides it, for testing.
    private static let local: URL = {
        if let text = UserDefaults.standard.string(forKey: "ServerURL"), let url = URL(string: text) { return url }
        return URL(string: "http://localhost:8787/")!
    }()
    /// The page being shown: this Mac's KodeBots, or the paired Mac's at home or through its tunnel.
    private var home: URL = MainWindowController.local
    /// The other Mac this window shows instead of this one, if it was paired with one.
    private var paired: (mac: RemoteMac, token: String)? = RemoteStore.load()
    private var finding: Task<Void, Never>?
    private var checking: Task<Void, Never>?
    private let network = NWPathMonitor()
    private var watchers: [NSObjectProtocol] = []
    private var web: WKWebView!
    private let offline = OfflineView()
    private let notifications = NotificationBridge()
    private var retry: Timer?
    private var background: NSKeyValueObservation?
    private var loadedOnce = false
    /// A prompt link that arrived before the page was ready.
    private var pendingPrompt: (String, String)?
    private var pendingFiles: [URL] = []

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
        // A Bot's voice memo arrives from the Mac a moment after Play is clicked; let it play then.
        config.mediaTypesRequiringUserActionForPlayback = []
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
        // "PDF" on a Page: the system's print sheet, which also saves as PDF.
        notifications.onPrint = { [weak self] in
            guard let self, let window = self.window else { return }
            let info = NSPrintInfo.shared.copy() as! NSPrintInfo
            info.horizontalPagination = .fit
            info.isVerticallyCentered = false
            let operation = self.web.printOperation(with: info)
            operation.view?.frame = self.web.bounds
            operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        }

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

        applyChrome(Self.savedChrome ?? NSColor(srgbRed: 0x1c / 255, green: 0x1c / 255, blue: 0x1c / 255, alpha: 1))
        // The title bar takes the page's background colour, and follows it when the theme is switched.
        background = web.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] web, _ in
            guard let self, self.loadedOnce, self.offline.isHidden else { return }
            self.applyChrome(web.underPageBackgroundColor)
        }

        window.center()
        window.setFrameAutosaveName("Main")
        // A MacBook moves: after waking, joining another network or coming back to the front, look again at
        // which way the other Mac answers, and switch if it changed.
        watchers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in self?.recheck() })
        watchers.append(NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in self?.recheck() })
        network.pathUpdateHandler = { [weak self] _ in DispatchQueue.main.async { self?.recheck() } }
        // With -Diagnose YES, a "KodeBotsRecheck" notification from another program does the same, for testing.
        if UserDefaults.standard.bool(forKey: "Diagnose") {
            watchers.append(DistributedNotificationCenter.default().addObserver(forName: Notification.Name("KodeBotsRecheck"), object: nil, queue: .main) { [weak self] _ in self?.recheck() })
        }
        network.start(queue: .global(qos: .utility))
        // `-PairText '<pairing text>'` pairs at launch without the dialog, for testing.
        // macOS reads command-line values as property lists, so pass the text in quotes: -PairText '"{\"host\": …}"'.
        // `-PairCode "host port code" -CheckCode "ABCD …"` pairs the typed-in way, answering the check-code question.
        if let text = UserDefaults.standard.string(forKey: "PairText") { pairNow(text) }
        else if let typed = UserDefaults.standard.string(forKey: "PairCode")?.split(separator: " ").map(String.init), typed.count == 3, let port = Int(typed[1]) {
            check(host: typed[0], port: port, code: typed[2])
        } else { load() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    // MARK: Loading

    private func load() {
        retry?.invalidate()
        retry = nil
        finding?.cancel()
        guard let paired else {
            home = Self.local
            web.load(URLRequest(url: home, timeoutInterval: 10))
            return
        }
        // Another Mac: find which way it answers, hand the web view this Mac's token as a cookie, then open it.
        finding = Task { @MainActor [weak self] in
            let (reach, learned) = await Remote.find(paired.mac, token: paired.token)
            guard let self, !Task.isCancelled, self.paired?.mac.host == paired.mac.host else { return }
            if learned != paired.mac { self.paired?.mac = learned; RemoteStore.save(learned) }
            switch reach {
            case .home(let url), .away(let url):
                self.home = url
                guard let cookie = Remote.cookie(for: url, token: paired.token) else { return self.showOffline(.unreachable) }
                self.web.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
                    self?.web.load(URLRequest(url: url, timeoutInterval: 15))
                }
            case .removed: self.showOffline(.removed)
            case .unreachable: self.showOffline(.unreachable)
            }
        }
    }

    /// Checks quietly whether the other Mac is still reached the same way; reloads only if not.
    private func recheck() {
        guard let paired, checking == nil else { return }
        if !offline.isHidden { return load() }   // it was not answering: try at once
        guard loadedOnce else { return }          // the first load is still under way
        checking = Task { @MainActor [weak self] in
            let (reach, learned) = await Remote.find(paired.mac, token: paired.token)
            guard let self else { return }
            self.checking = nil
            guard self.paired?.mac.host == paired.mac.host else { return }
            if learned != paired.mac { self.paired?.mac = learned; RemoteStore.save(learned) }
            switch reach {
            case .home(let url), .away(let url): if url != self.home { self.load() }
            case .removed: self.showOffline(.removed)
            case .unreachable: self.showOffline(.unreachable)
            }
        }
    }

    /// The token's cookie goes when the pairing does.
    private func forgetCookie() {
        let store = web.configuration.websiteDataStore.httpCookieStore
        store.getAllCookies { cookies in for cookie in cookies where cookie.name == "kb_device" { store.delete(cookie) } }
    }

    /// The other Mac's certificate is one it made itself: it is trusted only if it is the one learned at pairing.
    /// Through the tunnel the address has an ordinary certificate, checked the ordinary way.
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard let mac = paired?.mac, space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == mac.host, space.port == mac.port else { return completionHandler(.performDefaultHandling, nil) }
        let (disposition, credential) = Pin.check(challenge, expected: mac.fingerprint)
        completionHandler(disposition, credential)
    }

    /// A `kodebots://app/v1/prompt?id=<bot id>&text=<message>` link: the text goes into that Bot's message box (the
    /// primary Bot's without an id), only if the box is empty, and is never sent by itself. The page does the rest.
    func openLink(_ url: URL) {
        guard url.scheme == "kodebots", url.host == "app", url.path == "/v1/prompt",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return }
        let text = String((items.first { $0.name == "text" }?.value ?? "").prefix(1000))
        let id = items.first { $0.name == "id" }?.value ?? ""
        guard !text.isEmpty, id.range(of: "^[A-Za-z0-9_-]{0,64}$", options: .regularExpression) != nil else { return }
        pendingPrompt = (id, text)
        showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        if loadedOnce { deliverPrompt() }
    }

    /// Files opened with KodeBots: attached to the message being written in the chat on screen (the primary Bot's
    /// when none is open), never sent by themselves. The page uploads them as if they had been dropped on it.
    func openFiles(_ urls: [URL]) {
        pendingFiles += urls
        showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        if loadedOnce { deliverFiles() }
    }

    private func deliverFiles() {
        let urls = pendingFiles.prefix(10)
        pendingFiles = []
        guard !urls.isEmpty else { return }
        var files: [[String: String]] = [], skipped: [String] = []
        for url in urls {
            var isFolder: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isFolder), !isFolder.boolValue,
                  let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size <= 20_000_000,
                  let data = try? Data(contentsOf: url) else { skipped.append(url.lastPathComponent); continue }
            let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? ""
            files.append(["name": url.lastPathComponent, "type": type, "data": data.base64EncodedString()])
        }
        if !skipped.isEmpty {
            let alert = NSAlert()
            alert.messageText = "Not attached: \(skipped.joined(separator: ", "))"
            alert.informativeText = "KodeBots attaches files of up to 20 MB, not folders."
            if let window { alert.beginSheetModal(for: window) } else { alert.runModal() }
        }
        guard !files.isEmpty else { return }
        // The page takes a moment after loading before it knows its Bots.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            self?.web.callAsyncJavaScript("if (window.kodebotsFiles) window.kodebotsFiles(files)", arguments: ["files": files], in: nil, in: .page) { _ in }
        }
    }

    private func deliverPrompt() {
        guard let (id, text) = pendingPrompt,
              let args = try? JSONSerialization.data(withJSONObject: [id, text]),
              let json = String(data: args, encoding: .utf8) else { return }
        pendingPrompt = nil
        // The page takes a moment after loading before it knows its Bots.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            self?.web.evaluateJavaScript("(function (a) { if (window.kodebotsPrompt) window.kodebotsPrompt(a[0], a[1]); })(\(json))")
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loadedOnce = true
        deliverPrompt()
        deliverFiles()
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
        showOffline(paired == nil ? .notRunning : .unreachable)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        // The other Mac said this one is no longer paired: say so instead of showing its error.
        if paired != nil, navigationResponse.isForMainFrame, (navigationResponse.response as? HTTPURLResponse)?.statusCode == 401 {
            decisionHandler(.cancel)
            showOffline(.removed)
            return
        }
        decisionHandler(.allow)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    enum Trouble { case notRunning, unreachable, removed }

    /// KodeBots is not answering: say so, and keep trying quietly until it does.
    private func showOffline(_ trouble: Trouble) {
        if UserDefaults.standard.bool(forKey: "Diagnose") { print("DIAGNOSE offline: \(trouble)"); fflush(stdout) }
        web.isHidden = true
        offline.isHidden = false
        window?.backgroundColor = .windowBackgroundColor
        window?.appearance = nil
        retry?.invalidate()
        retry = nil
        let tryAgain = OfflineView.Action(title: "Try Again", run: { [weak self] in self?.load() })
        let otherMac = OfflineView.Action(title: "Connect to Another Mac…", run: { [weak self] in self?.connectToAnotherMac(nil) })
        let thisMac = OfflineView.Action(title: "Use This Mac's KodeBots", run: { [weak self] in self?.useThisMac(nil) })
        let host = paired?.mac.host ?? "the other Mac"
        switch trouble {
        case .notRunning:
            offline.show(title: "KodeBots isn't running",
                         detail: "KodeBots runs in the background on this Mac, and this window shows it. It will appear here as soon as it starts.\n\nTo start it, run scripts/login-item.sh on in the KodeBots folder. Or show the KodeBots that runs on another Mac.",
                         actions: [tryAgain, otherMac])
            retry = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in self?.load() }
        case .unreachable:
            let away = paired?.mac.remote == nil
                ? "Away from home it can only be reached if that Mac has away access set up."
                : "Away from home it is tried through that Mac's away address too."
            offline.show(title: "Can't reach the other Mac",
                         detail: "This window shows the KodeBots on \(host). It isn't answering: check that the other Mac is awake, that both are on the same Wi-Fi, and that phone access is on in its Settings. \(away) KodeBots keeps trying.",
                         actions: [tryAgain, thisMac])
            retry = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in self?.load() }
        case .removed:
            forgetCookie()
            offline.show(title: "This Mac was removed",
                         detail: "The KodeBots on \(host) no longer accepts this Mac. To connect again, copy a new pairing text from Settings → Phone on that Mac.",
                         actions: [OfflineView.Action(title: "Pair Again…", run: { [weak self] in self?.connectToAnotherMac(nil) }), thisMac])
        }
    }

    // MARK: Another Mac

    /// Asks for what the other Mac shows next to its QR code: its address, port and pairing code. Its pairing text,
    /// pasted into any of the fields, does the same in one go.
    @objc func connectToAnotherMac(_ sender: Any?) {
        showWindow(nil)
        let panel = NSAlert()
        panel.messageText = "Show the KodeBots on another Mac"
        panel.informativeText = "On the Mac that runs your Bots, open Settings → Phone, switch phone access on and click Pair a phone or Mac. Type in what it shows, or paste its pairing text into any field. Both Macs must be on the same Wi-Fi.\n\nThis window then shows that Mac's Bots, with the same limits as the iPhone app: keys, saved logins and setup stay on that Mac."
        let address = NSTextField(string: paired?.mac.host ?? "")
        address.placeholderString = "192.168.1.20"
        let port = NSTextField(string: String(paired?.mac.port ?? 8797))
        let code = NSTextField(string: "")
        code.placeholderString = "Pairing code or pairing text"
        let grid = NSGridView(views: [
            [NSTextField(labelWithString: "Mac address"), address],
            [NSTextField(labelWithString: "Port"), port],
            [NSTextField(labelWithString: "Pairing code"), code],
        ])
        grid.rowSpacing = 8
        grid.columnSpacing = 10
        grid.column(at: 0).xPlacement = .trailing
        grid.rowAlignment = .firstBaseline
        for field in [address, port, code] { field.widthAnchor.constraint(equalToConstant: 250).isActive = true }
        grid.frame = NSRect(x: 0, y: 0, width: 360, height: 92)
        panel.accessoryView = grid
        panel.addButton(withTitle: "Connect")
        panel.addButton(withTitle: "Cancel")
        panel.window.initialFirstResponder = address.stringValue.isEmpty ? address : code
        present(panel) { [weak self] answer in
            guard answer == .alertFirstButtonReturn, let self else { return }
            let values = [address, port, code].map { $0.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) }
            if let text = values.first(where: { $0.hasPrefix("{") }) { return self.pairNow(text) }
            let host = values[0].lowercased(), number = Int(values[1]) ?? 0
            let typed = values[2].replacingOccurrences(of: " ", with: "").uppercased()
            guard !host.isEmpty, (1...65535).contains(number), typed.range(of: "^[0-9A-F]{10}$", options: .regularExpression) != nil else {
                return self.tell("Couldn't connect", "Type the Mac address, port and 10-character pairing code exactly as the other Mac shows them, or paste its pairing text.")
            }
            self.check(host: host, port: number, code: typed)
        }
    }

    /// Typed in by hand, this Mac learns the other Mac's certificate only now. Before trusting it, the person
    /// compares a short check code with the one the other Mac shows: that proves nothing else answered instead.
    private func check(host: String, port: Int, code: String) {
        Task { @MainActor in
            do {
                let fp = try await Remote.fingerprint(host: host, port: port)
                let shown = stride(from: 0, to: 16, by: 4).map { i in fp.dropFirst(i).prefix(4).uppercased() }.joined(separator: " ")
                if let given = UserDefaults.standard.string(forKey: "CheckCode") {   // for testing: answer the question
                    if UserDefaults.standard.bool(forKey: "Diagnose") { print("DIAGNOSE check code \(shown)"); fflush(stdout) }
                    if given == shown { self.pairWith(host: host, port: port, fp: fp, code: code) }
                    return
                }
                let panel = NSAlert()
                panel.messageText = "Does the check code match?"
                panel.informativeText = "The other Mac shows a check code next to the pairing code. Only continue if it is exactly:\n\n\(shown)\n\nIf it is different, something else answered at \(host). Cancel and try again."
                panel.addButton(withTitle: "It Matches")
                panel.addButton(withTitle: "Cancel")
                self.present(panel) { [weak self] answer in
                    if answer == .alertFirstButtonReturn { self?.pairWith(host: host, port: port, fp: fp, code: code) }
                }
            } catch {
                self.tell("Couldn't connect", error.localizedDescription)
            }
        }
    }

    private func pairWith(host: String, port: Int, fp: String, code: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["host": host, "port": port, "fp": fp, "code": code]),
              let text = String(data: data, encoding: .utf8) else { return }
        pairNow(text)
    }

    private func tell(_ title: String, _ text: String) {
        if UserDefaults.standard.bool(forKey: "Diagnose") { print("DIAGNOSE \(title): \(text)"); fflush(stdout) }
        let panel = NSAlert()
        panel.messageText = title
        panel.informativeText = text
        panel.addButton(withTitle: "OK")
        present(panel) { _ in }
    }

    private func pairNow(_ text: String) {
        Task { @MainActor in
            do {
                let (mac, token) = try await Remote.pair(text: text)
                RemoteStore.save(mac, token: token)
                self.paired = (mac, token)
                self.loadedOnce = false
                self.load()
            } catch {
                self.tell("Couldn't connect", error.localizedDescription)
                if self.paired == nil { self.load() }
            }
        }
    }

    @objc func useThisMac(_ sender: Any?) {
        guard let paired else { return }
        let panel = NSAlert()
        panel.messageText = "Show this Mac's KodeBots instead?"
        panel.informativeText = "This window stops showing the Bots on \(paired.mac.host), and this Mac forgets the pairing. To show them again you'll need a new pairing text. You can also remove this Mac from Settings → Phone on that Mac."
        panel.addButton(withTitle: "Use This Mac")
        panel.addButton(withTitle: "Cancel")
        present(panel) { [weak self] answer in
            guard answer == .alertFirstButtonReturn, let self else { return }
            RemoteStore.clear()
            self.forgetCookie()
            self.paired = nil
            self.loadedOnce = false
            self.load()
        }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(useThisMac(_:)) { return paired != nil }
        return true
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
        let ours = frame.isMainFrame && origin.host == home.host && origin.port == (home.port ?? (home.scheme == "https" ? 443 : 80))
        decisionHandler(ours ? .grant : .deny)
    }
}

/// Shown instead of the page while KodeBots is not answering.
final class OfflineView: NSView {
    struct Action { let title: String; let run: () -> Void }

    private let title = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let buttons = NSStackView()
    private var actions: [Action] = []

    override init(frame: NSRect) {
        super.init(frame: frame)
        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        title.font = .systemFont(ofSize: 20, weight: .semibold)
        detail.alignment = .center
        detail.textColor = .secondaryLabelColor
        buttons.orientation = .horizontal
        buttons.spacing = 10

        let stack = NSStackView(views: [icon, title, detail, buttons])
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
            detail.widthAnchor.constraint(lessThanOrEqualToConstant: 440),
            stack.centerXAnchor.constraint(equalTo: centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    /// The first action is the default button.
    func show(title text: String, detail more: String, actions list: [Action]) {
        title.stringValue = text
        detail.stringValue = more
        actions = list
        buttons.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for (index, action) in list.enumerated() {
            let button = NSButton(title: action.title, target: self, action: #selector(pressed(_:)))
            button.bezelStyle = .rounded
            button.tag = index
            if index == 0 { button.keyEquivalent = "\r" }
            buttons.addArrangedSubview(button)
        }
    }

    @objc private func pressed(_ sender: NSButton) { actions[sender.tag].run() }
}

/// `KodeBots -Diagnose YES` prints what this web view offers the page, as one line of JSON, after the first load.
enum Diagnostics {
    private static var done = false

    /// In a DEBUG build, with `-Measure <file>` as well, the script in that file (one expression, which may be a promise) is run in
    /// the page afterwards and its answer printed: how speed is measured in this app's own web view, not a browser's.
    private static func measureIfAsked(_ web: WKWebView) {
        #if DEBUG
        guard let path = UserDefaults.standard.string(forKey: "Measure"), let script = try? String(contentsOfFile: path, encoding: .utf8) else { return }
        web.callAsyncJavaScript("return JSON.stringify(await (\(script)\n));", arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): print("DIAGNOSE measure " + ((value as? String) ?? "no answer"))
            case .failure(let error): print("DIAGNOSE measure failed: \(error.localizedDescription)")
            }
            fflush(stdout)
        }
        #endif
    }

    static func reportIfAsked(_ web: WKWebView) {
        guard !done, UserDefaults.standard.bool(forKey: "Diagnose") else { return }
        done = true
        // Waits for the page to settle, then also tries the live stream, a read and a change, as the page would.
        let probe = """
        await new Promise((r) => setTimeout(r, 2500));
        const es = new EventSource("/api/events");
        const stream = await new Promise((r) => { es.onopen = () => r("open"); es.onerror = () => r("error"); setTimeout(() => r("timeout"), 3000); });
        es.close();
        const state = await fetch("/api/state").then((r) => r.json()).catch((e) => ({ error: String(e) }));
        const first = state.bots && state.bots[0];
        const change = first ? await fetch("/api/bots/" + first.id + "/read", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.status) : null;
        const imgs = [...document.images];
        const picture = await new Promise((r) => { const i = new Image(); i.onload = () => r(i.naturalWidth); i.onerror = () => r("error"); i.src = "/api/files/image?path=waterfall.jpg"; setTimeout(() => r("timeout"), 4000); });
        return JSON.stringify({
          title: document.title,
          location: location.origin,
          theme: document.documentElement.dataset.theme || null,
          secureContext: window.isSecureContext,
          notification: typeof Notification, notificationPermission: window.Notification ? Notification.permission : null,
          speechRecognition: typeof (window.SpeechRecognition || window.webkitSpeechRecognition),
          clipboardWrite: !!(navigator.clipboard && navigator.clipboard.writeText),
          bots: document.querySelectorAll(".sidebar nav > *").length,
          limited: state.limited || false, stateBots: state.bots ? state.bots.length : state.error,
          stream, change,
          images: imgs.length, imagesLoaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
          cookieVisibleToPage: document.cookie.includes("kb_device"),
          picture, prefersDark: matchMedia("(prefers-color-scheme: dark)").matches, macTheme: state.settings && state.settings.theme
        });
        """
        web.callAsyncJavaScript(probe, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): print("DIAGNOSE " + ((value as? String) ?? "no answer"))
            case .failure(let error): print("DIAGNOSE failed: \(error.localizedDescription)")
            }
            fflush(stdout)
            measureIfAsked(web)
        }
    }
}
