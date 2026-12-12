import Contacts
import CoreLocation
import EventKit
import SwiftUI
import UIKit
import UserNotifications

/// What a Bot may use on this iPhone when you ask it to in its chat: the calendar, reminders, contacts, where the
/// phone is, timers, Apple Home (see HomeApp.swift) and Apple Health (HealthApp.swift). The Mac passes the request on (after you approved it in the chat); this does the work with
/// the phone's own permission and sends back plain text. Nothing here runs unless the app is open in front of you.
enum PhoneApp: String, CaseIterable, Identifiable {
    case calendar, reminders, contacts, location, timer, home, health
    var id: String { rawValue }
    var title: String {
        switch self {
        case .calendar: return "Calendar"
        case .reminders: return "Reminders"
        case .contacts: return "Contacts"
        case .location: return "Location"
        case .timer: return "Timers and alarms"
        case .home: return "Home"
        case .health: return "Health"
        }
    }
    var hint: String {
        switch self {
        case .calendar: return "Read your events, and add, change or delete them. Never a repeating event, and nobody is invited."
        case .reminders: return "Read your reminders, and add, change, check off or delete them."
        case .contacts: return "Look someone up by name, or list your contacts. Read only."
        case .location: return "Read where this iPhone is right now, as a position."
        case .timer:
            if #available(iOS 26.0, *) { return "A timer or one-time alarm that rings like the phone's own, also in silent mode; a timer counts down on the Lock Screen. With alarms off for KodeBots, a notification instead." }
            return "A timer or one-time alarm, as a KodeBots notification with a sound. Not a Clock alarm: it does not ring through silent mode."
        case .home: return "Read your Apple Home accessories and change them: lights, fans, blinds, thermostats. A lock, garage door or security system asks you every time."
        case .health: return "Read the Health data you allow, like heart rate, activity and sleep, when you ask about it. It goes to your Bot's model to answer you, asks you every time, and never changes your Health data."
        }
    }
    var symbol: String {
        switch self {
        case .calendar: return "calendar"
        case .reminders: return "checklist"
        case .contacts: return "person.crop.circle"
        case .location: return "location"
        case .timer: return "timer"
        case .home: return "house"
        case .health: return "heart"
        }
    }
    /// Apple Home is in this copy of the app only when it was built with Apple's Home permission (see project.yml).
    static let homeBuilt = (Bundle.main.object(forInfoDictionaryKey: "KodeBotsHome") as? String) == "YES"
    /// The apps this copy can offer, in the order they are listed under This iPhone.
    static var offered: [PhoneApp] { allCases.filter { ($0 != .home || homeBuilt) && ($0 != .health || healthBuilt) } }
    /// The same for Apple Health: it too needs a permission from Apple that only a signed-in Xcode can fetch.
    static let healthBuilt = (Bundle.main.object(forInfoDictionaryKey: "KodeBotsHealth") as? String) == "YES"
}

enum PhoneAccess { case allowed, notAsked, denied }

/// The request as the Mac hands it over. Every part is optional: each app reads the ones it needs.
struct PhoneAsk: Decodable, Sendable {
    let app: String
    let action: String
    let args: Args
    struct Args: Decodable, Sendable {
        var from: String?, to: String?, id: String?, title: String?, start: String?, end: String?
        var allDay: Bool?, location: String?, notes: String?, calendar: String?
        var due: String?, list: String?, includeCompleted: Bool?
        var query: String?, minutes: Double?, time: String?, label: String?
        var name: String?, setting: String?, value: String?, room: String?
        var what: [String]?
        enum CodingKeys: String, CodingKey {
            case from, to, id, title, start, end, location, notes, calendar, due, list, query, minutes, time, label, name, setting, value, room, what
            case allDay = "all_day", includeCompleted = "include_completed"
        }
    }
}
struct OpenPhoneRequests: Decodable, Sendable {
    struct One: Decodable, Sendable { let id: String }
    let requests: [One]
}

struct PhoneFailure: Error { let text: String }

@MainActor
final class PhoneApps: NSObject, CLLocationManagerDelegate {
    static let shared = PhoneApps()
    private let store = EKEventStore()
    private let locator = CLLocationManager()
    private var fix: CheckedContinuation<CLLocation, Error>?
    private var locationAnswer: CheckedContinuation<Void, Never>?
    static let timerPrefix = "bot-timer-"

    private override init() { super.init(); locator.delegate = self }

    // MARK: Permission

    func access(_ app: PhoneApp) async -> PhoneAccess {
        switch app {
        case .calendar: return Self.eventAccess(EKEventStore.authorizationStatus(for: .event))
        case .reminders: return Self.eventAccess(EKEventStore.authorizationStatus(for: .reminder))
        case .contacts:
            switch CNContactStore.authorizationStatus(for: .contacts) {
            case .authorized, .limited: return .allowed
            case .notDetermined: return .notAsked
            default: return .denied
            }
        case .location:
            switch locator.authorizationStatus {
            case .authorizedWhenInUse, .authorizedAlways: return .allowed
            case .notDetermined: return .notAsked
            default: return .denied
            }
        case .timer:
            // Either kind will do: the phone's own alarms (iOS 26 and later), or a notification.
            if #available(iOS 26.0, *) {
                let real = RealAlarms.access()
                if real != .denied { return real }
            }
            switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
            case .authorized, .provisional, .ephemeral: return .allowed
            case .notDetermined: return .notAsked
            default: return .denied
            }
        case .home: return await HomeApp.shared.access()
        case .health: return await HealthApp.shared.access()
        }
    }
    private static func eventAccess(_ status: EKAuthorizationStatus) -> PhoneAccess {
        switch status {
        case .fullAccess: return .allowed
        case .notDetermined: return .notAsked
        default: return .denied   // "write only" is not enough: a Bot has to read what it changes
        }
    }

    /// Asks the phone for the permission if it has not been asked yet. Returns what the access is afterwards.
    @discardableResult
    func allow(_ app: PhoneApp) async -> PhoneAccess {
        guard await access(app) == .notAsked else { return await access(app) }
        switch app {
        case .calendar: _ = try? await store.requestFullAccessToEvents()
        case .reminders: _ = try? await store.requestFullAccessToReminders()
        case .contacts: _ = try? await CNContactStore().requestAccess(for: .contacts)
        case .location:
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                locationAnswer = c
                locator.requestWhenInUseAuthorization()
            }
        case .timer:
            if #available(iOS 26.0, *), RealAlarms.access() == .notAsked, await RealAlarms.allow() == .allowed { return .allowed }
            _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        case .home: return await HomeApp.shared.allow()
        case .health: return await HealthApp.shared.allow()
        }
        return await access(app)
    }
    private func need(_ app: PhoneApp) async throws {
        if await allow(app) != .allowed {
            throw PhoneFailure(text: "\(app.title) access is turned off for KodeBots on this iPhone. The person can turn it on in KodeBots on the phone under Settings › This iPhone, or in the iPhone's own Settings under Apps › KodeBots. Tell them that; do not retry until they have.")
        }
    }

    // MARK: Running a request

    func run(_ ask: PhoneAsk) async -> (ok: Bool, text: String) {
        guard let app = PhoneApp(rawValue: ask.app) else { return (false, "This version of KodeBots on the iPhone cannot use that app.") }
        if app == .home, !PhoneApp.homeBuilt {
            return (false, "KodeBots on this iPhone was installed without Apple Home, so it cannot read or change accessories. Tell the person: Apple Home is added when the app is installed from a Mac whose Xcode is signed in with their Apple ID.")
        }
        if app == .health, !PhoneApp.healthBuilt {
            return (false, "KodeBots on this iPhone was installed without Apple Health, so it cannot read Health data. Tell the person: Apple Health is added when the app is installed from a Mac whose Xcode is signed in with their Apple ID.")
        }
        do {
            try await need(app)
            switch app {
            case .calendar: return (true, try calendar(ask.action, ask.args))
            case .reminders: return (true, try await reminders(ask.action, ask.args))
            case .contacts: return (true, try await contacts(ask.action, ask.args))
            case .location: return (true, try await whereAmI())
            case .timer: return (true, try await timer(ask.action, ask.args))
            case .home: return (true, try await HomeApp.shared.run(ask.action, ask.args))
            case .health: return (true, try await HealthApp.shared.read(ask.args))
            }
        } catch let failure as PhoneFailure {
            return (false, failure.text)
        } catch {
            return (false, "The iPhone could not do that: \(error.localizedDescription)")
        }
    }

    // MARK: Dates

    static func date(_ text: String?) -> (date: Date, dayOnly: Bool)? {
        guard let text = text?.trimmingCharacters(in: .whitespaces), !text.isEmpty else { return nil }
        if let d = ISO8601DateFormatter().date(from: text) { return (d, false) }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        for format in ["yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm"] {
            f.dateFormat = format
            if let d = f.date(from: text) { return (d, false) }
        }
        f.dateFormat = "yyyy-MM-dd"
        if let d = f.date(from: text) { return (d, true) }
        return nil
    }
    private static func need(_ text: String?, _ what: String) throws -> (date: Date, dayOnly: Bool) {
        guard let d = date(text) else { throw PhoneFailure(text: "Could not read \(what) “\(text ?? "")”. Use the phone's local time like 2026-12-14T15:00.") }
        return d
    }
    private static let shown: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "EEE yyyy-MM-dd HH:mm"
        return f
    }()
    private static let shownDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "EEE yyyy-MM-dd"
        return f
    }()
    private static func oneLine(_ text: String?, _ limit: Int = 200) -> String {
        String((text ?? "").replacingOccurrences(of: "\n", with: " ").prefix(limit))
    }

    // MARK: Calendar

    private func describe(_ e: EKEvent) -> String {
        var parts = ["id: \(e.eventIdentifier ?? "?")", e.title ?? "(no title)"]
        parts.append(e.isAllDay ? "all day \(Self.shownDay.string(from: e.startDate))" : "\(Self.shown.string(from: e.startDate)) to \(Self.shown.string(from: e.endDate))")
        parts.append("calendar: \(e.calendar?.title ?? "?")")
        if let place = e.location, !place.isEmpty { parts.append("location: \(Self.oneLine(place))") }
        if e.hasRecurrenceRules { parts.append("repeating (cannot be changed here)") }
        if let notes = e.notes, !notes.isEmpty { parts.append("notes: \(Self.oneLine(notes))") }
        return parts.joined(separator: " | ")
    }
    private func event(_ id: String?) throws -> EKEvent {
        guard let id, let e = store.event(withIdentifier: id) else { throw PhoneFailure(text: "There is no event with that id any more. List the events again.") }
        if e.hasRecurrenceRules || e.isDetached { throw PhoneFailure(text: "“\(e.title ?? "That event")” is a repeating event, which cannot be changed or deleted from here. The person can change it in the Calendar app.") }
        if !(e.calendar?.allowsContentModifications ?? false) { throw PhoneFailure(text: "“\(e.title ?? "That event")” is in a calendar that cannot be changed (\(e.calendar?.title ?? "read only")).") }
        return e
    }
    private func calendar(_ action: String, _ a: PhoneAsk.Args) throws -> String {
        switch action {
        case "list":
            let from = Self.date(a.from)?.date ?? Date()
            var to = Self.date(a.to).map { $0.dayOnly ? $0.date.addingTimeInterval(86_400) : $0.date } ?? from.addingTimeInterval(7 * 86_400)
            if to <= from { to = from.addingTimeInterval(86_400) }
            let found = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: nil)).sorted { $0.startDate < $1.startDate }
            if found.isEmpty { return "No events between \(Self.shown.string(from: from)) and \(Self.shown.string(from: to)) (the phone's time, \(TimeZone.current.identifier))." }
            let rows = found.prefix(80).map(describe)
            return "Events between \(Self.shown.string(from: from)) and \(Self.shown.string(from: to)) (the phone's time, \(TimeZone.current.identifier)):\n" + rows.joined(separator: "\n")
                + (found.count > 80 ? "\n(\(found.count - 80) more not shown: ask for a shorter range)" : "")
        case "add":
            let start = try Self.need(a.start, "the start")
            let e = EKEvent(eventStore: store)
            e.title = a.title ?? "New event"
            e.isAllDay = a.allDay ?? start.dayOnly
            e.startDate = start.date
            e.endDate = Self.date(a.end)?.date ?? (e.isAllDay ? start.date : start.date.addingTimeInterval(3600))
            if e.endDate < e.startDate { throw PhoneFailure(text: "The end is before the start.") }
            e.location = a.location
            e.notes = a.notes
            if let name = a.calendar, !name.isEmpty {
                guard let cal = store.calendars(for: .event).first(where: { $0.title.caseInsensitiveCompare(name) == .orderedSame && $0.allowsContentModifications }) else {
                    let names = store.calendars(for: .event).filter(\.allowsContentModifications).map(\.title).joined(separator: ", ")
                    throw PhoneFailure(text: "There is no calendar named “\(name)” that can take new events. The ones that can: \(names).")
                }
                e.calendar = cal
            } else {
                guard let cal = store.defaultCalendarForNewEvents else { throw PhoneFailure(text: "This iPhone has no calendar that can take new events.") }
                e.calendar = cal
            }
            try store.save(e, span: .thisEvent, commit: true)
            return "Added. " + describe(e)
        case "update":
            let e = try event(a.id)
            if let title = a.title { e.title = title }
            if let start = Self.date(a.start) {
                let length = e.endDate.timeIntervalSince(e.startDate)
                e.startDate = start.date
                e.endDate = start.date.addingTimeInterval(length)   // moving the start keeps how long it is
                if start.dayOnly, a.allDay == nil { e.isAllDay = true }
            } else if a.start != nil { _ = try Self.need(a.start, "the start") }
            if let end = Self.date(a.end) { e.endDate = end.date } else if a.end != nil { _ = try Self.need(a.end, "the end") }
            if let allDay = a.allDay { e.isAllDay = allDay }
            if e.endDate < e.startDate { throw PhoneFailure(text: "The end is before the start.") }
            if let place = a.location { e.location = place }
            if let notes = a.notes { e.notes = notes }
            try store.save(e, span: .thisEvent, commit: true)
            return "Changed. " + describe(e)
        case "delete":
            let e = try event(a.id), was = describe(e)
            try store.remove(e, span: .thisEvent, commit: true)
            return "Deleted. " + was
        default:
            throw PhoneFailure(text: "The calendar cannot do “\(action)”.")
        }
    }

    // MARK: Reminders

    private func describe(_ r: EKReminder) -> String {
        var parts = ["id: \(r.calendarItemIdentifier)", r.title ?? "(no title)"]
        if let due = r.dueDateComponents, let date = Calendar.current.date(from: due) {
            parts.append("due \(due.hour == nil ? Self.shownDay.string(from: date) : Self.shown.string(from: date))")
        }
        parts.append("list: \(r.calendar?.title ?? "?")")
        if r.isCompleted { parts.append("done") }
        if let notes = r.notes, !notes.isEmpty { parts.append("notes: \(Self.oneLine(notes))") }
        return parts.joined(separator: " | ")
    }
    private func reminder(_ id: String?) throws -> EKReminder {
        guard let id, let r = store.calendarItem(withIdentifier: id) as? EKReminder else { throw PhoneFailure(text: "There is no reminder with that id any more. List the reminders again.") }
        return r
    }
    private func setDue(_ r: EKReminder, _ text: String?) throws {
        guard text != nil else { return }
        let due = try Self.need(text, "the due time")
        r.dueDateComponents = Calendar.current.dateComponents(due.dayOnly ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute], from: due.date)
        // A reminder with a time rings at that time, as one made in the Reminders app does.
        r.alarms?.forEach { r.removeAlarm($0) }
        if !due.dayOnly { r.addAlarm(EKAlarm(absoluteDate: due.date)) }
    }
    private func reminders(_ action: String, _ a: PhoneAsk.Args) async throws -> String {
        switch action {
        case "list":
            var lists: [EKCalendar]? = nil
            if let name = a.list, !name.isEmpty {
                let match = store.calendars(for: .reminder).filter { $0.title.caseInsensitiveCompare(name) == .orderedSame }
                if match.isEmpty { throw PhoneFailure(text: "There is no reminders list named “\(name)”. The lists: \(store.calendars(for: .reminder).map(\.title).joined(separator: ", ")).") }
                lists = match
            }
            let predicate = a.includeCompleted == true ? store.predicateForReminders(in: lists)
                : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
            let rows: [String] = await withCheckedContinuation { c in
                store.fetchReminders(matching: predicate) { found in
                    let sorted = (found ?? []).sorted {
                        let a = $0.dueDateComponents.flatMap { Calendar.current.date(from: $0) } ?? .distantFuture
                        let b = $1.dueDateComponents.flatMap { Calendar.current.date(from: $0) } ?? .distantFuture
                        return a < b
                    }
                    c.resume(returning: sorted.prefix(100).map { r in
                        var parts = ["id: \(r.calendarItemIdentifier)", r.title ?? "(no title)"]
                        if let due = r.dueDateComponents, let date = Calendar.current.date(from: due) {
                            let f = DateFormatter()
                            f.locale = Locale(identifier: "en_US_POSIX")
                            f.dateFormat = due.hour == nil ? "EEE yyyy-MM-dd" : "EEE yyyy-MM-dd HH:mm"
                            parts.append("due \(f.string(from: date))")
                        }
                        parts.append("list: \(r.calendar?.title ?? "?")")
                        if r.isCompleted { parts.append("done") }
                        if let notes = r.notes, !notes.isEmpty { parts.append("notes: \(String(notes.replacingOccurrences(of: "\n", with: " ").prefix(200)))") }
                        return parts.joined(separator: " | ")
                    })
                }
            }
            return rows.isEmpty ? "No reminders\(a.includeCompleted == true ? "" : " waiting")." : "Reminders (the phone's time, \(TimeZone.current.identifier)):\n" + rows.joined(separator: "\n")
        case "add":
            let r = EKReminder(eventStore: store)
            r.title = a.title ?? "New reminder"
            r.notes = a.notes
            if let name = a.list, !name.isEmpty {
                guard let cal = store.calendars(for: .reminder).first(where: { $0.title.caseInsensitiveCompare(name) == .orderedSame && $0.allowsContentModifications }) else {
                    throw PhoneFailure(text: "There is no reminders list named “\(name)”. The lists: \(store.calendars(for: .reminder).map(\.title).joined(separator: ", ")).")
                }
                r.calendar = cal
            } else {
                guard let cal = store.defaultCalendarForNewReminders() else { throw PhoneFailure(text: "This iPhone has no reminders list that can take new reminders.") }
                r.calendar = cal
            }
            try setDue(r, a.due)
            try store.save(r, commit: true)
            return "Added. " + describe(r)
        case "update":
            let r = try reminder(a.id)
            if let title = a.title { r.title = title }
            if let notes = a.notes { r.notes = notes }
            try setDue(r, a.due)
            try store.save(r, commit: true)
            return "Changed. " + describe(r)
        case "complete":
            let r = try reminder(a.id)
            r.isCompleted = true
            try store.save(r, commit: true)
            return "Checked off. " + describe(r)
        case "delete":
            let r = try reminder(a.id), was = describe(r)
            try store.remove(r, commit: true)
            return "Deleted. " + was
        default:
            throw PhoneFailure(text: "Reminders cannot do “\(action)”.")
        }
    }

    // MARK: Contacts

    private func contacts(_ action: String, _ a: PhoneAsk.Args) async throws -> String {
        let query = (a.query ?? "").trimmingCharacters(in: .whitespaces)
        let search = action == "search"
        if search, query.isEmpty { throw PhoneFailure(text: "Give a name to look up.") }
        // Reading the address book can take a moment, so it happens off the main thread.
        return try await Task.detached(priority: .userInitiated) { () throws -> String in
            let book = CNContactStore()
            let name = CNContactFormatter.descriptorForRequiredKeys(for: .fullName)
            if search {
                let keys: [CNKeyDescriptor] = [name, CNContactOrganizationNameKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor,
                                               CNContactEmailAddressesKey as CNKeyDescriptor, CNContactPostalAddressesKey as CNKeyDescriptor, CNContactBirthdayKey as CNKeyDescriptor]
                let found = try book.unifiedContacts(matching: CNContact.predicateForContacts(matchingName: query), keysToFetch: keys)
                if found.isEmpty { return "Nobody named “\(query)” in the contacts this iPhone shares with KodeBots." }
                return found.prefix(15).map { c in
                    var lines = [CNContactFormatter.string(from: c, style: .fullName) ?? c.organizationName]
                    if !c.organizationName.isEmpty, lines[0] != c.organizationName { lines.append("  company: \(c.organizationName)") }
                    for p in c.phoneNumbers { lines.append("  phone\(p.label.map { " (" + CNLabeledValue<NSString>.localizedString(forLabel: $0) + ")" } ?? ""): \(p.value.stringValue)") }
                    for e in c.emailAddresses { lines.append("  email\(e.label.map { " (" + CNLabeledValue<NSString>.localizedString(forLabel: $0) + ")" } ?? ""): \(e.value)") }
                    for ad in c.postalAddresses { lines.append("  address: \(CNPostalAddressFormatter.string(from: ad.value, style: .mailingAddress).replacingOccurrences(of: "\n", with: ", "))") }
                    if let b = c.birthday, let month = b.month, let day = b.day { lines.append("  birthday: \(b.year.map { "\($0)-" } ?? "")\(String(format: "%02d-%02d", month, day))") }
                    return lines.joined(separator: "\n")
                }.joined(separator: "\n") + (found.count > 15 ? "\n(\(found.count - 15) more match: ask with a fuller name)" : "")
            }
            var rows: [String] = []
            var total = 0
            let request = CNContactFetchRequest(keysToFetch: [name, CNContactOrganizationNameKey as CNKeyDescriptor, CNContactPhoneNumbersKey as CNKeyDescriptor])
            request.sortOrder = .userDefault
            try book.enumerateContacts(with: request) { c, _ in
                total += 1
                guard rows.count < 300 else { return }
                let who = CNContactFormatter.string(from: c, style: .fullName) ?? c.organizationName
                rows.append(who.isEmpty ? "(no name)" : who + (c.phoneNumbers.first.map { " · \($0.value.stringValue)" } ?? ""))
            }
            if rows.isEmpty { return "The contacts this iPhone shares with KodeBots are empty." }
            return "\(total) contacts\(total > rows.count ? " (the first \(rows.count) shown)" : ""):\n" + rows.joined(separator: "\n")
        }.value
    }

    // MARK: Location

    private func whereAmI() async throws -> String {
        let place: CLLocation = try await withCheckedThrowingContinuation { c in
            fix?.resume(throwing: PhoneFailure(text: "Another request for the position took over."))
            fix = c
            locator.desiredAccuracy = kCLLocationAccuracyHundredMeters
            locator.requestLocation()
        }
        let precise = locator.accuracyAuthorization == .fullAccuracy
        return String(format: "latitude %.5f, longitude %.5f, accurate to about %.0f m%@. Read %@ (the phone's time, %@). This is a position only, not an address.",
                      place.coordinate.latitude, place.coordinate.longitude, max(place.horizontalAccuracy, 0),
                      precise ? "" : " (the phone gives KodeBots only an approximate position)",
                      Self.shown.string(from: place.timestamp), TimeZone.current.identifier)
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        Task { @MainActor in self.fix?.resume(returning: last); self.fix = nil }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            self.fix?.resume(throwing: PhoneFailure(text: "The iPhone could not find where it is just now (\(error.localizedDescription)). Try again in a moment."))
            self.fix = nil
        }
    }
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            guard manager.authorizationStatus != .notDetermined else { return }
            self.locationAnswer?.resume()
            self.locationAnswer = nil
        }
    }

    // MARK: Timers and alarms

    private func timer(_ action: String, _ a: PhoneAsk.Args) async throws -> String {
        // iOS 26 and later: the phone's own kind of timer and alarm (Alarms.swift). Before that, or when the phone
        // will not let KodeBots set those, a notification. Listing and cancelling cover both kinds.
        var real: String?
        if #available(iOS 26.0, *), RealAlarms.access() == .allowed {
            do { real = try await RealAlarms.run(action, a) }
            catch is RealAlarms.Refused { real = nil }
            if let real, action == "timer" || action == "alarm" || (action == "cancel" && RealAlarms.isId(a.id)) { return real }
        }
        let center = UNUserNotificationCenter.current()
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX")
        clock.dateFormat = "EEE HH:mm"
        switch action {
        case "timer", "alarm":
            let content = UNMutableNotificationContent()
            let label = (a.label ?? "").trimmingCharacters(in: .whitespaces)
            content.sound = .default
            content.userInfo = ["botTimer": true]
            let trigger: UNNotificationTrigger
            let fires: Date
            if action == "timer" {
                guard let minutes = a.minutes, minutes > 0, minutes <= 1440 else { throw PhoneFailure(text: "A timer runs for up to 24 hours: give its length in minutes.") }
                content.title = "Timer done"
                content.body = label.isEmpty ? Self.length(minutes) : label
                fires = Date().addingTimeInterval(minutes * 60)
                trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, minutes * 60), repeats: false)
            } else {
                let parts = (a.time ?? "").split(separator: ":").compactMap { Int($0) }
                guard parts.count == 2, (0..<24).contains(parts[0]), (0..<60).contains(parts[1]) else { throw PhoneFailure(text: "Give the alarm's time as HH:MM, like 07:30.") }
                var at = DateComponents()
                at.hour = parts[0]; at.minute = parts[1]
                guard let next = Calendar.current.nextDate(after: Date(), matching: at, matchingPolicy: .nextTime) else { throw PhoneFailure(text: "Could not work out when that is.") }
                content.title = "Alarm"
                content.body = label.isEmpty ? String(format: "%02d:%02d", parts[0], parts[1]) : label
                fires = next
                trigger = UNCalendarNotificationTrigger(dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: next), repeats: false)
            }
            let id = Self.timerPrefix + String(UUID().uuidString.prefix(8)).lowercased()
            content.userInfo["fires"] = fires.timeIntervalSince1970
            content.userInfo["what"] = action
            try await center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
            return "\(action == "timer" ? "Timer started" : "Alarm set"): it goes off \(clock.string(from: fires)) (the phone's time). id: \(id). It arrives as a KodeBots notification with a sound, not as a Clock alarm, so it does not ring through silent mode or a Focus."
        case "list":
            let waiting = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(Self.timerPrefix) }
            if waiting.isEmpty { return real ?? "No timers or alarms set from KodeBots are waiting." }
            return ((real.map { $0.hasPrefix("No ") ? [] : [$0] } ?? []) + waiting.map { r in
                let fires = (r.content.userInfo["fires"] as? Double).map { clock.string(from: Date(timeIntervalSince1970: $0)) } ?? "?"
                return "id: \(r.identifier) | \(r.content.userInfo["what"] as? String ?? "timer") | goes off \(fires) | \(r.content.body) | as a notification"
            }).joined(separator: "\n")
        case "cancel":
            let waiting = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(Self.timerPrefix) }
            if let id = a.id, !id.isEmpty {
                guard waiting.contains(id) else { throw PhoneFailure(text: "No waiting timer or alarm has that id. It may have gone off already.") }
                center.removePendingNotificationRequests(withIdentifiers: [id])
                return "Cancelled \(id)."
            }
            center.removePendingNotificationRequests(withIdentifiers: waiting)
            if let real, real != "Nothing was waiting." { return waiting.isEmpty ? real : "\(real) And \(waiting.count) set as notifications." }
            return waiting.isEmpty ? "Nothing was waiting." : "Cancelled \(waiting.count)."
        default:
            throw PhoneFailure(text: "Timers cannot do “\(action)”.")
        }
    }
    static func length(_ minutes: Double) -> String {
        if minutes < 1 { return "\(Int((minutes * 60).rounded())) seconds" }
        let whole = Int(minutes.rounded())
        return whole >= 60 ? "\(whole / 60) h \(whole % 60) min" : "\(whole) min"
    }
}

/// Settings › This iPhone: what Bots may use on this phone, and the phone's own permission for each.
struct ThisPhonePage: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var access: [PhoneApp: PhoneAccess] = [:]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
                Text("A Bot can use these when you ask it to in its own chat, while KodeBots is open on this iPhone. It asks for your OK in the chat each time, unless you chose “Always allow” on the Mac.")
                    .font(.small).foregroundStyle(Theme.muted).padding(.horizontal, 4)
                VStack(spacing: 0) {
                    ForEach(PhoneApp.offered) { app in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: app.symbol).font(.system(size: 17)).foregroundStyle(Theme.text).frame(width: 26).padding(.top, 2)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(app.title).font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text)
                                Text(app.hint).font(.small).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 8)
                            switch access[app] {
                            case .allowed?:
                                // Health never says what was allowed, only that it was asked: the choices are in the Health app.
                                Text(app == .health ? "Asked" : "Allowed").font(.small).foregroundStyle(Theme.muted).padding(.top, 3)
                            case .denied?:
                                Button("Open Settings") {
                                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                                }
                                .buttonStyle(PillButtonStyle())
                            default:
                                Button("Allow") { Task { access[app] = await PhoneApps.shared.allow(app); Haptics.tap() } }
                                    .buttonStyle(PillButtonStyle(kind: .primary))
                            }
                        }
                        .padding(.horizontal, 14).padding(.vertical, 12)
                        if app != PhoneApp.offered.last { Hairline().padding(.leading, 52) }
                    }
                }
                .card(padding: 0)
        }
        .task { await load() }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await load() } } }   // back from the phone's Settings
    }
    private func load() async {
        for app in PhoneApp.offered { access[app] = await PhoneApps.shared.access(app) }
    }
}
