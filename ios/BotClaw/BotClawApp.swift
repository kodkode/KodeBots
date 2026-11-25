import SwiftUI

@main
struct BotClawApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            Group {
                if model.isPaired { BotsView() } else { PairingView() }
            }
            .environmentObject(model)
            .alert("KodeBots", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(model.error ?? "") }
        }
    }
}
