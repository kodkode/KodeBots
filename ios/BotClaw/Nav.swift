import SwiftUI

/// Where a screen can lead. Home owns the stack; any screen can push onto it or go back to home.
enum Route: Hashable {
    case chat(String)
    case details(String)
    /// A routine of a Bot; no id means a new one.
    case routine(bot: String, id: String?)
    case page(bot: String, id: String)
    case group(String)
}

@MainActor
final class Nav: ObservableObject {
    @Published var path: [Route] = []
    func home() { path = [] }
}
