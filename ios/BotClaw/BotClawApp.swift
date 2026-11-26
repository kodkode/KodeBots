import SwiftUI

@main
struct BotClawApp: App {
    @StateObject private var model = AppModel()
    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue
    @Environment(\.scenePhase) private var scenePhase
    @State private var lingering = UIBackgroundTaskIdentifier.invalid

    var body: some Scene {
        WindowGroup {
            Group {
                if model.isPaired { BotsView() } else { PairingView() }
            }
            .environmentObject(model)
            .tint(Theme.text)   // the product has no accent colour of its own: colour comes from the Bots
            .preferredColorScheme(Appearance(rawValue: appearance)?.scheme)
            // With notifications on, ask iOS for the short while it allows after you leave the app, so a Bot
            // that finishes or needs you in that time can still say so.
            .onChange(of: scenePhase) {
                if scenePhase == .background, Notifier.wanted, lingering == .invalid {
                    lingering = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(lingering); lingering = .invalid }
                } else if scenePhase == .active, lingering != .invalid {
                    UIApplication.shared.endBackgroundTask(lingering); lingering = .invalid
                }
                // Back in front, perhaps somewhere else: see whether the Mac is next door or reached from away.
                if scenePhase == .active { model.wake() }
            }
            .alert("KodeBots", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(model.error ?? "") }
        }
    }
}
