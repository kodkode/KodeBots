import Foundation
import HomeKit

/// Apple Home for a Bot: what accessories there are and what each is set to, and changing one setting of one
/// accessory. Like the other phone apps it runs only after you approved the request in the chat, with the phone's
/// own Home permission, and only while KodeBots is open.
///
/// One entry in the list is one part of an accessory that can be read or set (a lamp, each outlet of a power strip,
/// the lock of a door). Each setting name stands for exactly one kind of HomeKit value, so a request to change
/// "brightness" can never move a lock: the Mac decides which card to show from the setting's name.
@MainActor
final class HomeApp: NSObject, HMHomeManagerDelegate {
    static let shared = HomeApp()
    private var manager: HMHomeManager?
    private var loaded = false
    /// Making the manager is what makes iOS ask for Home access, so it is not made before the person chose Allow.
    private static let askedKey = "home.asked"

    private func start() -> HMHomeManager {
        if let manager { return manager }
        let made = HMHomeManager()
        made.delegate = self
        manager = made
        return made
    }
    nonisolated func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
        Task { @MainActor in self.loaded = true }
    }
    nonisolated func homeManager(_ manager: HMHomeManager, didUpdate status: HMHomeManagerAuthorizationStatus) {
        Task { @MainActor in if status.contains(.determined), !status.contains(.authorized) { self.loaded = true } }
    }
    private func wait(upTo seconds: Double, until done: () -> Bool) async {
        var left = Int(seconds * 10)
        while !done(), left > 0 { try? await Task.sleep(for: .milliseconds(100)); left -= 1 }
    }

    // MARK: Permission

    func access() async -> PhoneAccess {
        guard UserDefaults.standard.bool(forKey: Self.askedKey) else { return .notAsked }
        let m = start()
        await wait(upTo: 3) { m.authorizationStatus.contains(.determined) || self.loaded }
        let status = m.authorizationStatus
        if status.contains(.authorized) { return .allowed }
        return status.contains(.determined) || status.contains(.restricted) ? .denied : .notAsked
    }
    func allow() async -> PhoneAccess {
        UserDefaults.standard.set(true, forKey: Self.askedKey)
        let m = start()
        // The question iOS shows stays up until it is answered.
        await wait(upTo: 120) { m.authorizationStatus.contains(.determined) }
        return await access()
    }

    // MARK: Settings a Bot can read or change

    private struct Setting {
        let key: String
        let type: String
        /// Text for a stored value; nil when the value makes no sense.
        let show: (Any) -> String?
        /// The value to store for what was asked; nil when it is not one of the allowed words or not a number.
        let parse: ((String) -> Any?)?
    }
    private static func number(_ v: Any) -> Double? { (v as? NSNumber)?.doubleValue }
    private static func words(_ names: [Int: String]) -> (Any) -> String? { { v in number(v).flatMap { names[Int($0)] } } }
    private static func pick(_ names: [String: Int]) -> (String) -> Any? { { text in names[text] } }
    private static let plain: (Any) -> String? = { v in number(v).map { $0 == $0.rounded() ? String(Int($0)) : String(format: "%.1f", $0) } }
    private static let amount: (String) -> Any? = { text in Double(text.replacingOccurrences(of: "%", with: "").replacingOccurrences(of: "°", with: "")) }
    private static let onOff: (Any) -> String? = { v in number(v).map { $0 != 0 ? "on" : "off" } }

    private static let settings: [Setting] = [
        Setting(key: "power", type: HMCharacteristicTypePowerState, show: onOff, parse: pick(["on": 1, "off": 0])),
        Setting(key: "power", type: HMCharacteristicTypeActive, show: onOff, parse: pick(["on": 1, "off": 0])),
        Setting(key: "brightness", type: HMCharacteristicTypeBrightness, show: plain, parse: amount),
        Setting(key: "hue", type: HMCharacteristicTypeHue, show: plain, parse: amount),
        Setting(key: "saturation", type: HMCharacteristicTypeSaturation, show: plain, parse: amount),
        Setting(key: "color_temperature", type: HMCharacteristicTypeColorTemperature, show: plain, parse: amount),
        Setting(key: "speed", type: HMCharacteristicTypeRotationSpeed, show: plain, parse: amount),
        Setting(key: "position", type: HMCharacteristicTypeTargetPosition, show: plain, parse: amount),
        Setting(key: "position now", type: HMCharacteristicTypeCurrentPosition, show: plain, parse: nil),
        Setting(key: "temperature", type: HMCharacteristicTypeTargetTemperature, show: plain, parse: amount),
        Setting(key: "temperature now", type: HMCharacteristicTypeCurrentTemperature, show: plain, parse: nil),
        Setting(key: "mode", type: HMCharacteristicTypeTargetHeatingCooling, show: words([0: "off", 1: "heat", 2: "cool", 3: "auto"]), parse: pick(["off": 0, "heat": 1, "cool": 2, "auto": 3])),
        Setting(key: "doing now", type: HMCharacteristicTypeCurrentHeatingCooling, show: words([0: "idle", 1: "heating", 2: "cooling"]), parse: nil),
        Setting(key: "lock", type: HMCharacteristicTypeTargetLockMechanismState, show: words([0: "unlocked", 1: "locked"]), parse: pick(["unlocked": 0, "locked": 1])),
        Setting(key: "lock now", type: HMCharacteristicTypeCurrentLockMechanismState, show: words([0: "unlocked", 1: "locked", 2: "jammed", 3: "unknown"]), parse: nil),
        Setting(key: "door", type: HMCharacteristicTypeTargetDoorState, show: words([0: "open", 1: "closed"]), parse: pick(["open": 0, "closed": 1])),
        Setting(key: "door now", type: HMCharacteristicTypeCurrentDoorState, show: words([0: "open", 1: "closed", 2: "opening", 3: "closing", 4: "stopped"]), parse: nil),
        Setting(key: "security", type: HMCharacteristicTypeTargetSecuritySystemState, show: words([0: "home", 1: "away", 2: "night", 3: "off"]), parse: pick(["home": 0, "away": 1, "night": 2, "off": 3])),
        Setting(key: "security now", type: HMCharacteristicTypeCurrentSecuritySystemState, show: words([0: "home", 1: "away", 2: "night", 3: "off", 4: "ALARM TRIGGERED"]), parse: nil),
        Setting(key: "humidity", type: HMCharacteristicTypeCurrentRelativeHumidity, show: plain, parse: nil),
        Setting(key: "motion", type: HMCharacteristicTypeMotionDetected, show: { v in number(v).map { $0 != 0 ? "yes" : "no" } }, parse: nil),
        Setting(key: "contact", type: HMCharacteristicTypeContactState, show: words([0: "closed", 1: "open"]), parse: nil),
        Setting(key: "battery", type: HMCharacteristicTypeBatteryLevel, show: plain, parse: nil),
    ]
    private static func setting(for c: HMCharacteristic) -> Setting? { settings.first { $0.type == c.characteristicType } }
    private static func known(_ s: HMService) -> [(Setting, HMCharacteristic)] {
        s.characteristics.compactMap { c in setting(for: c).map { ($0, c) } }
    }

    private func describe(_ service: HMService, in home: HMHome, several: Bool) -> String? {
        guard let accessory = service.accessory else { return nil }
        let parts = Self.known(service)
        guard !parts.isEmpty else { return nil }
        var row = ["id: \(service.uniqueIdentifier.uuidString)", service.name]
        if service.name.caseInsensitiveCompare(accessory.name) != .orderedSame { row.append("part of: \(accessory.name)") }
        row.append("room: \(accessory.room?.name ?? "none")")
        if several { row.append("home: \(home.name)") }
        if !accessory.isReachable { row.append("NOT RESPONDING") }
        let values = parts.compactMap { (setting, c) -> String? in
            guard let v = c.value, let text = setting.show(v) else { return setting.parse == nil ? nil : "\(setting.key): ?" }
            return "\(setting.key): \(text)"
        }
        row.append(values.joined(separator: ", "))
        return row.joined(separator: " | ")
    }

    @MainActor private final class Count { var n = 0 }

    // MARK: Running a request

    func run(_ action: String, _ a: PhoneAsk.Args) async throws -> String {
        let m = start()
        await wait(upTo: 8) { self.loaded }
        let homes = m.homes
        if homes.isEmpty { return "Apple Home on this iPhone has no home set up, so there are no accessories." }
        switch action {
        case "list":
            let room = (a.room ?? "").trimmingCharacters(in: .whitespaces)
            var services: [(HMHome, HMService)] = []
            for home in homes {
                for accessory in home.accessories where room.isEmpty || accessory.room?.name.caseInsensitiveCompare(room) == .orderedSame {
                    for service in accessory.services where !Self.known(service).isEmpty { services.append((home, service)) }
                }
            }
            if services.isEmpty {
                let rooms = Set(homes.flatMap { $0.accessories.compactMap { $0.room?.name } }).sorted().joined(separator: ", ")
                return room.isEmpty ? "Apple Home has no accessory with a setting KodeBots can read." : "No accessory in a room named “\(room)”. The rooms: \(rooms)."
            }
            // What HomeKit remembers can be old: ask each accessory that answers, but never wait long for a slow one.
            let waiting = Count()
            for (_, service) in services where service.accessory?.isReachable == true {
                for (_, c) in Self.known(service) where c.properties.contains(HMCharacteristicPropertyReadable) {
                    waiting.n += 1
                    c.readValue { _ in Task { @MainActor in waiting.n -= 1 } }
                }
            }
            await wait(upTo: 5) { waiting.n <= 0 }
            let rows = services.sorted { ($0.1.accessory?.room?.name ?? "", $0.1.name) < ($1.1.accessory?.room?.name ?? "", $1.1.name) }
                .prefix(150).compactMap { describe($0.1, in: $0.0, several: homes.count > 1) }
            return "Apple Home accessories (temperatures in Celsius; “now” values are read only):\n" + rows.joined(separator: "\n")
                + (services.count > 150 ? "\n(\(services.count - 150) more not shown: ask for one room)" : "")
        case "set":
            guard let id = a.id.flatMap({ UUID(uuidString: $0) }) else { throw PhoneFailure(text: "Give the accessory's id from list.") }
            var found: (HMHome, HMService)?
            for home in homes { for accessory in home.accessories { for service in accessory.services where service.uniqueIdentifier == id { found = (home, service) } } }
            guard let (home, service) = found, let accessory = service.accessory else { throw PhoneFailure(text: "Apple Home has no accessory with that id. List the accessories again.") }
            // The card the person approved named an accessory: it has to be this one.
            let named = (a.name ?? "").trimmingCharacters(in: .whitespaces)
            guard named.caseInsensitiveCompare(service.name) == .orderedSame || named.caseInsensitiveCompare(accessory.name) == .orderedSame else {
                throw PhoneFailure(text: "That id belongs to “\(service.name)”, not “\(named)”. List the accessories again and use the id and name from the same line.")
            }
            let key = a.setting ?? ""
            guard let (setting, c) = Self.known(service).first(where: { $0.0.key == key && $0.0.parse != nil }) else {
                let can = Self.known(service).filter { $0.0.parse != nil }.map { $0.0.key }
                throw PhoneFailure(text: "“\(service.name)” has no setting called “\(key)”. It has: \(can.isEmpty ? "nothing that can be changed" : can.joined(separator: ", ")).")
            }
            guard c.properties.contains(HMCharacteristicPropertyWritable) else { throw PhoneFailure(text: "“\(service.name)” does not let its \(key) be changed.") }
            guard accessory.isReachable else { throw PhoneFailure(text: "“\(service.name)” is not responding right now, so it was not changed.") }
            let asked = (a.value ?? "").trimmingCharacters(in: .whitespaces).lowercased()
            guard let value = setting.parse?(asked) else { throw PhoneFailure(text: "“\(asked)” is not a value \(key) can take.") }
            if let n = (value as? Double) ?? (value as? Int).map(Double.init) {
                if let low = c.metadata?.minimumValue?.doubleValue, n < low { throw PhoneFailure(text: "The lowest \(key) “\(service.name)” takes is \(Self.plain(NSNumber(value: low)) ?? "?").") }
                if let high = c.metadata?.maximumValue?.doubleValue, n > high { throw PhoneFailure(text: "The highest \(key) “\(service.name)” takes is \(Self.plain(NSNumber(value: high)) ?? "?").") }
            }
            do { try await c.writeValue(value) }
            catch { throw PhoneFailure(text: "Apple Home could not change “\(service.name)”: \(error.localizedDescription)") }
            return "Done. " + (describe(service, in: home, several: homes.count > 1) ?? service.name)
        default:
            throw PhoneFailure(text: "Apple Home cannot do “\(action)”.")
        }
    }
}
