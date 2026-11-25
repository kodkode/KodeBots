import AppKit

// KodeBots for the Mac: one window showing the KodeBots that runs in the background on this Mac
// (http://localhost:8787). The app holds no data of its own; quitting it does not stop the Bots.
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
