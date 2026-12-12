import AlarmKit
import Foundation
import SwiftUI

/// Timers and alarms a Bot sets, as the phone's own kind (iOS 26 and later): they ring like the Clock app's, also
/// in silent mode or a Focus, with Stop on the screen, and a timer counts down on the Lock Screen with a Cancel
/// button. Only the ones KodeBots set can be listed or cancelled.
@available(iOS 26.0, *)
@MainActor
enum RealAlarms {
    /// What each waiting one is for, kept here because the system gives back only its id and state.
    private struct Kept: Codable { var what: String; var label: String; var fires: Double }
    private static let key = "bot-alarms"
    private static var kept: [String: Kept] {
        get { (UserDefaults.standard.data(forKey: key)).flatMap { try? JSONDecoder().decode([String: Kept].self, from: $0) } ?? [:] }
        set { UserDefaults.standard.set(try? JSONEncoder().encode(newValue), forKey: key) }
    }

    /// The phone would not set it. The caller then sets a notification instead.
    struct Refused: Error {}
    static func isId(_ text: String?) -> Bool { UUID(uuidString: text ?? "") != nil }

    static func access() -> PhoneAccess {
        switch AlarmManager.shared.authorizationState {
        case .authorized: return .allowed
        case .notDetermined: return .notAsked
        default: return .denied
        }
    }
    static func allow() async -> PhoneAccess {
        _ = try? await AlarmManager.shared.requestAuthorization()
        return access()
    }

    static func run(_ action: String, _ a: PhoneAsk.Args) async throws -> String {
        let manager = AlarmManager.shared
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.dateFormat = "EEE HH:mm"
        let label = (a.label ?? "").trimmingCharacters(in: .whitespaces)
        func attributes(_ what: String, _ words: String, countdown: Bool) -> AlarmAttributes<BotAlarmInfo> {
            let title = LocalizedStringResource(stringLiteral: words)
            let alert: AlarmPresentation.Alert
            if #available(iOS 26.1, *) { alert = AlarmPresentation.Alert(title: title) }
            else { alert = AlarmPresentation.Alert(title: title, stopButton: AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.circle")) }
            return AlarmAttributes(presentation: AlarmPresentation(alert: alert, countdown: countdown ? AlarmPresentation.Countdown(title: title) : nil),
                                   metadata: BotAlarmInfo(what: what, label: words), tintColor: .orange)
        }
        func failed(_ error: Error) -> Error {
            if case AlarmManager.AlarmError.maximumLimitReached = error { return PhoneFailure(text: "The phone will not hold more alarms from KodeBots. Cancel one first.") }
            return Refused()
        }
        switch action {
        case "timer":
            guard let minutes = a.minutes, minutes > 0, minutes <= 1440 else { throw PhoneFailure(text: "A timer runs for up to 24 hours: give its length in minutes.") }
            let words = label.isEmpty ? "Timer · \(PhoneApps.length(minutes))" : label
            let id = UUID(), fires = Date().addingTimeInterval(minutes * 60)
            do { _ = try await manager.schedule(id: id, configuration: .timer(duration: max(1, minutes * 60), attributes: attributes("timer", words, countdown: true))) }
            catch { throw failed(error) }
            remember(id, Kept(what: "timer", label: words, fires: fires.timeIntervalSince1970))
            return "Timer started: it goes off \(clock.string(from: fires)) (the phone's time). id: \(id.uuidString.lowercased()). It rings like the phone's own timer, also in silent mode, and counts down on the Lock Screen with a Cancel button."
        case "alarm":
            let parts = (a.time ?? "").split(separator: ":").compactMap { Int($0) }
            guard parts.count == 2, (0..<24).contains(parts[0]), (0..<60).contains(parts[1]) else { throw PhoneFailure(text: "Give the alarm's time as HH:MM, like 07:30.") }
            var at = DateComponents()
            at.hour = parts[0]; at.minute = parts[1]
            guard let next = Calendar.current.nextDate(after: Date(), matching: at, matchingPolicy: .nextTime) else { throw PhoneFailure(text: "Could not work out when that is.") }
            let words = label.isEmpty ? String(format: "Alarm · %02d:%02d", parts[0], parts[1]) : label
            let id = UUID()
            do { _ = try await manager.schedule(id: id, configuration: .alarm(schedule: .fixed(next), attributes: attributes("alarm", words, countdown: false))) }
            catch { throw failed(error) }
            remember(id, Kept(what: "alarm", label: words, fires: next.timeIntervalSince1970))
            return "Alarm set: it goes off \(clock.string(from: next)) (the phone's time). id: \(id.uuidString.lowercased()). It rings like the phone's own alarm, also in silent mode or a Focus."
        case "list":
            let waiting = live(manager)
            if waiting.isEmpty { return "No timers or alarms set from KodeBots are waiting." }
            return waiting.map { id, k in "id: \(id) | \(k.what) | goes off \(clock.string(from: Date(timeIntervalSince1970: k.fires))) | \(k.label)" }.joined(separator: "\n")
        case "cancel":
            let waiting = live(manager)
            if let given = a.id?.lowercased(), !given.isEmpty {
                guard let id = UUID(uuidString: given) else { throw Refused() }   // a notification's id: the caller's
                guard waiting.contains(where: { $0.0 == given }) else { throw PhoneFailure(text: "No waiting timer or alarm has that id. It may have gone off already.") }
                do { try manager.cancel(id: id) } catch { throw PhoneFailure(text: "The phone would not cancel it: \(error.localizedDescription)") }
                forget(given)
                return "Cancelled \(given)."
            }
            for (text, _) in waiting { if let id = UUID(uuidString: text) { try? manager.cancel(id: id) }; forget(text) }
            return waiting.isEmpty ? "Nothing was waiting." : "Cancelled \(waiting.count)."
        default:
            throw PhoneFailure(text: "Timers cannot do “\(action)”.")
        }
    }

    private static func remember(_ id: UUID, _ k: Kept) { var all = kept; all[id.uuidString.lowercased()] = k; kept = all }
    private static func forget(_ id: String) { var all = kept; all[id] = nil; kept = all }
    /// The ones still waiting, soonest first. Ones the system no longer has (they rang, or were cancelled from the
    /// Lock Screen) are dropped from the list kept here.
    private static func live(_ manager: AlarmManager) -> [(String, Kept)] {
        let have = Set(((try? manager.alarms) ?? []).map { $0.id.uuidString.lowercased() })
        var all = kept
        for id in all.keys where !have.contains(id) { all[id] = nil }
        if all.count != kept.count { kept = all }
        return all.sorted { $0.value.fires < $1.value.fires }.map { ($0.key, $0.value) }
    }
}
