import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var main: MainWindowController?
    private var early: [URL] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = MainMenu.build()
        let controller = MainWindowController()
        main = controller
        controller.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        // What the app was opened with (a file from Finder, a link) arrives before there is a window to take it.
        let waiting = early
        early = []
        if !waiting.isEmpty { application(NSApp, open: waiting) }
    }

    // kodebots:// links (see MainWindowController.openLink), and files opened with KodeBots (Open With in Finder,
    // or dropped on the Dock icon), which are attached to the message being written (see openFiles).
    func application(_ application: NSApplication, open urls: [URL]) {
        guard main != nil else { early += urls; return }
        for url in urls where !url.isFileURL { main?.openLink(url) }
        let files = urls.filter(\.isFileURL)
        if !files.isEmpty { main?.openFiles(files) }
    }

    // Clicking the Dock icon brings the window back after it was closed.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        main?.showWindow(nil)
        return true
    }

    // Closing the window only hides it, so the page keeps running and notifications keep coming.
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
}

enum MainMenu {
    // No item here uses the page's own shortcuts (⌘K, ⌘B, ⌘I, ⌘N, ⌘F, ⌘L, ⌘/, ⌘, and the rest in its ⌘/ list):
    // the page handles those itself, and a menu shortcut would swallow them.
    static func build() -> NSMenu {
        let name = "KodeBots"
        let bar = NSMenu()

        let app = NSMenu()
        app.addItem(withTitle: "About \(name)", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Connect to Another Mac…", action: #selector(MainWindowController.connectToAnotherMac(_:)), keyEquivalent: "")
        app.addItem(withTitle: "Use This Mac's KodeBots", action: #selector(MainWindowController.useThisMac(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide \(name)", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
            .keyEquivalentModifierMask = [.command, .option]
        app.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Quit \(name)", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        add(app, to: bar)

        // Without these, copy and paste do nothing in a web view.
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z")
            .keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        add(edit, to: bar)

        let view = NSMenu(title: "View")
        view.addItem(withTitle: "Reload", action: #selector(MainWindowController.reload(_:)), keyEquivalent: "r")
        view.addItem(.separator())
        view.addItem(withTitle: "Actual Size", action: #selector(MainWindowController.zoomReset(_:)), keyEquivalent: "0")
        view.addItem(withTitle: "Zoom In", action: #selector(MainWindowController.zoomIn(_:)), keyEquivalent: "+")
        view.addItem(withTitle: "Zoom Out", action: #selector(MainWindowController.zoomOut(_:)), keyEquivalent: "-")
        view.addItem(.separator())
        view.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.command, .control]
        add(view, to: bar)

        let window = NSMenu(title: "Window")
        window.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        window.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        add(window, to: bar)
        NSApp.windowsMenu = window
        return bar
    }

    private static func add(_ menu: NSMenu, to bar: NSMenu) {
        let item = NSMenuItem()
        item.submenu = menu
        bar.addItem(item)
    }
}
