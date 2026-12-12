import Foundation
import Security

/// What the share sheet needs to send something to a Bot without opening the app: a copy of the pairing and the
/// Bots' names, kept in a part of the Keychain that the app and its share extension both reach. The app's own
/// pairing stays where it always was; this copy is written by the app and removed when the phone is unpaired.
enum ShareKit {
    struct Entry: Codable, Identifiable, Hashable { let id: String; let name: String; let primary: Bool }
    struct Kit: Codable { var connection: Connection; var token: String; var bots: [Entry] }

    /// "<team>.app.botclaw.shared", from each target's Info.plist.
    private static var group: String? { Bundle.main.object(forInfoDictionaryKey: "KodeBotsSharedKeychain") as? String }
    private static var query: [String: Any]? {
        guard let group, !group.isEmpty else { return nil }
        return [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.botclaw.shared",
                kSecAttrAccount as String: "share-kit", kSecAttrAccessGroup as String: group]
    }

    static func load() -> Kit? {
        guard var q = query else { return nil }
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(Kit.self, from: data)
    }
    static func save(_ kit: Kit) {
        guard let q = query, let data = try? JSONEncoder().encode(kit) else { return }
        let change: [String: Any] = [kSecValueData as String: data]
        if SecItemUpdate(q as CFDictionary, change as CFDictionary) == errSecSuccess { return }
        var add = q
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
    static func clear() {
        guard let q = query else { return }
        SecItemDelete(q as CFDictionary)
    }
}
