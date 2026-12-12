import SwiftUI
import UserNotifications

@main
struct BotClawApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var model = AppModel()
    @AppStorage(Appearance.key) private var appearance = Appearance.system.rawValue
    @Environment(\.scenePhase) private var scenePhase
    @State private var lingering = UIBackgroundTaskIdentifier.invalid

    init() {
        // The buttons on the voice chat's and dictation's Live Activities run here, in the app (BotActivity.swift).
        ActivityButtons.hangUp = { await CallCenter.shared.hangUpFromActivity() }
        ActivityButtons.mute = { await CallCenter.shared.muteFromActivity() }
        ActivityButtons.sendDictation = { await SiriDictation.shared.send() }
        ActivityButtons.cancelDictation = { await SiriDictation.shared.cancel() }
        CallCenter.shared.clearLeftovers()
    }

    var body: some Scene {
        WindowGroup {
            Group {
                if model.isPaired { BotsView() } else { PairingView() }
            }
            .environmentObject(model)
            .onReceive(Push.shared.$address) { model.push(address: $0) }
            .onOpenURL { Links.open($0); Handoffs.take() }
            .task { Handoffs.take() }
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
                // And what the notifications said is on screen now, so they need not stay in the list.
                if scenePhase == .active { model.wake(); UNUserNotificationCenter.current().removeAllDeliveredNotifications(); LiveStatus.backInApp(model: model); Handoffs.take() }
                // Leaving while a Bot you just wrote to is still working: the Lock Screen keeps showing how it goes.
                // It has to start on the way out (iOS refuses once the app is fully in the background); coming
                // straight back, as after a look at Control Center, ends it again above.
                // (Not while on a voice chat: the call has its own Live Activity.)
                if scenePhase != .active, CallCenter.shared.botId == nil { LiveStatus.leftApp(model: model) }
            }
            .alert("KodeBots", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(model.error ?? "") }
        }
    }
}
