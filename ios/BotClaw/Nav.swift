import SwiftUI

/// Where a screen can lead. Home owns the stack; any screen can push onto it or go back to home.
enum Route: Hashable {
    case chat(String)
    case details(String)
    /// A routine of a Bot; no id means a new one.
    case routine(bot: String, id: String?)
    case page(bot: String, id: String)
    case group(String)
    /// What waits for you, what ran without you, the latest replies and Pages.
    case today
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
    @Published var path: [Route] = []
    func home() { path = [] }
}
