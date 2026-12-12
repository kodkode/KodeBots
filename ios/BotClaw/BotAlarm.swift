import ActivityKit
import AlarmKit
import AppIntents
import Foundation
import SwiftUI

/// What a timer or alarm a Bot set carries with it. Shared by the app (which sets it) and the widget that draws
/// its countdown on the Lock Screen and in the Dynamic Island. iOS 26 and later only: before that a timer is a
/// KodeBots notification (see PhoneApps.swift).
@available(iOS 26.0, *)
struct BotAlarmInfo: AlarmMetadata {
    /// "timer" or "alarm".
    var what: String
    /// The words the Bot gave it, or its length or clock time.
    var label: String
}

/// The Cancel button on a running timer's countdown.
@available(iOS 26.0, *)
struct CancelBotAlarm: LiveActivityIntent {
    static var title: LocalizedStringResource = "Cancel timer"
    static var isDiscoverable: Bool { false }
    @Parameter(title: "Timer") var alarmID: String
    init() { alarmID = "" }
    init(alarmID: String) { self.alarmID = alarmID }
    func perform() async throws -> some IntentResult {
        if let id = UUID(uuidString: alarmID) { try? AlarmManager.shared.cancel(id: id) }
        return .result()
    }
}
