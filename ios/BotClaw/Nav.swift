import SwiftUI

/// Where a screen can lead. Home owns the stack; any screen can push onto it or go back to home.
enum Route: Hashable {
    case chat(String)
    case details(String)
    /// A routine of a Bot; no id means a new one.
    case routine(bot: String, id: String?)
    case page(bot: String, id: String)
    /// What a Page held before, and one of those versions.
    case pageVersions(bot: String, page: String)
    case pageVersion(bot: String, page: String, id: String)
    case group(String)
    /// What waits for you, what ran without you, the latest replies and Pages.
    case today
    /// Everything the Bots did, and everything they may do without asking.
    case record, allowed
    /// A Bot's computer: its browser and the workspace.
    case computer(String)
    /// A folder or a file of the workspace, by its path inside it.
    case folder(String)
    case file(String)
    /// Everything a Bot has made: Pages, pictures, files and links.
    case library(String)
}

@MainActor
final class Nav: ObservableObject {
    /// The keyboard goes before another screen opens. Left up, iOS brought it back on the way back, over the message field.
    @Published var path: [Route] = [] {
        didSet { if path.count > oldValue.count { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) } }
    }
    func home() { path = [] }
}
