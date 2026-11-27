import AppKit
import CryptoKit
import Security

/// The KodeBots on another Mac, which this app can show instead of the one on this Mac.
///
/// It is paired once, with the text that Mac shows under Settings → Phone, and reached through that Mac's
/// phone door: the same encrypted, paired connection the iPhone uses, with the same limits. At home this app
/// connects straight to that Mac and insists on the certificate it learned at pairing. Away, if that Mac has a
/// tunnel address, it uses that instead; only that Mac, over the pinned connection, can say what the address is.
struct RemoteMac: Codable, Equatable {
    var host: String
    var port: Int
    var fingerprint: String
    var remote: String?

    var homeURL: URL? { URL(string: "https://\(host):\(port)/") }
    var awayURL: URL? { remote.flatMap { URL(string: $0.hasSuffix("/") ? $0 : $0 + "/") } }
}

enum RemoteError: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let text) = self { text } else { nil } }
}

/// Where the pairing is kept: the address and fingerprint in this app's settings, the token in the Keychain.
enum RemoteStore {
    private static let key = "RemoteMac"
    private static let service = "app.botclaw.mac.remote"

    static func load() -> (mac: RemoteMac, token: String)? {
        guard let data = UserDefaults.standard.data(forKey: key),
              let mac = try? JSONDecoder().decode(RemoteMac.self, from: data),
              let token = readToken() else { return nil }
        return (mac, token)
    }

    static func save(_ mac: RemoteMac, token: String? = nil) {
        if let data = try? JSONEncoder().encode(mac) { UserDefaults.standard.set(data, forKey: key) }
        if let token { writeToken(token) }
    }

    static func clear() {
        UserDefaults.standard.removeObject(forKey: key)
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service] as CFDictionary)
    }

    private static func readToken() -> String? {
        var found: CFTypeRef?
        let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service,
                                      kSecAttrAccount: "token", kSecReturnData: true]
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private static func writeToken(_ token: String) {
        let match: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: "token"]
        SecItemDelete(match as CFDictionary)
        var add = match
        add[kSecValueData] = Data(token.utf8)
        add[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}

/// The SHA-256 fingerprint of a connection's certificate, and whether it is the one expected.
/// The other Mac's certificate is one it made itself, so the usual chain of trust says nothing about it.
enum Pin {
    static func fingerprint(_ trust: SecTrust) -> String? {
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else { return nil }
        return SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map { String(format: "%02x", $0) }.joined()
    }

    static func check(_ challenge: URLAuthenticationChallenge, expected: String) -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else { return (.performDefaultHandling, nil) }
        return fingerprint(trust) == expected.lowercased() ? (.useCredential, URLCredential(trust: trust)) : (.cancelAuthenticationChallenge, nil)
    }
}

/// Looks at a certificate and trusts nothing.
private final class Sniffer: NSObject, URLSessionDelegate {
    private(set) var seen: String?
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if let trust = challenge.protectionSpace.serverTrust { seen = Pin.fingerprint(trust) }
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}

private final class Pinner: NSObject, URLSessionDelegate {
    let expected: String
    private(set) var mismatch = false
    init(expected: String) { self.expected = expected }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let (disposition, credential) = Pin.check(challenge, expected: expected)
        if disposition == .cancelAuthenticationChallenge { mismatch = true }
        completionHandler(disposition, credential)
    }
}

enum Remote {
    /// Which way the other Mac answers now.
    enum Reach { case home(URL), away(URL), removed, unreachable }

    /// Pairs with the Mac that showed `text` (the same thing its QR code holds). Returns the pairing and this Mac's token.
    static func pair(text: String) async throws -> (RemoteMac, String) {
        guard let data = text.trimmingCharacters(in: .whitespacesAndNewlines).data(using: .utf8),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let host = payload["host"] as? String, !host.isEmpty,
              let port = payload["port"] as? Int,
              let fp = payload["fp"] as? String, fp.count == 64,
              let code = payload["code"] as? String else {
            throw RemoteError.message("That isn't a KodeBots pairing text. Copy it again from Settings → Phone on the other Mac, or type the address, port and pairing code instead.")
        }
        let mac = RemoteMac(host: host, port: port, fingerprint: fp.lowercased(), remote: nil)
        guard let url = URL(string: "https://\(host):\(port)/m/pair") else { throw RemoteError.message("The address in that pairing text isn't valid.") }
        var request = URLRequest(url: url, timeoutInterval: 10)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "name": Host.current().localizedName ?? "Mac", "kind": "mac"])

        let pinner = Pinner(expected: mac.fingerprint)
        let session = URLSession(configuration: .ephemeral, delegate: pinner, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let answer: (Data, URLResponse)
        do { answer = try await session.data(for: request) } catch {
            if pinner.mismatch { throw RemoteError.message("Something answered at \(host), but it isn't the Mac that showed this pairing text. Nothing was paired.") }
            throw RemoteError.message("Nothing answered at \(host). Check that both Macs are on the same Wi-Fi and that phone access is on in the other Mac's Settings.")
        }
        let body = (try? JSONSerialization.jsonObject(with: answer.0)) as? [String: Any]
        guard (answer.1 as? HTTPURLResponse)?.statusCode == 200, let token = body?["token"] as? String else {
            throw RemoteError.message((body?["error"] as? String) ?? "The other Mac did not accept the pairing.")
        }
        return (mac, token)
    }

    /// The fingerprint of whatever answers at this address, without trusting it: for pairing by hand, where the
    /// person compares its start with the check code the other Mac shows.
    static func fingerprint(host: String, port: Int) async throws -> String {
        guard let url = URL(string: "https://\(host):\(port)/m/ping") else { throw RemoteError.message("That Mac address isn't valid.") }
        let sniffer = Sniffer()
        let session = URLSession(configuration: .ephemeral, delegate: sniffer, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        _ = try? await session.data(for: URLRequest(url: url, timeoutInterval: 8))   // always refused: only the certificate is wanted
        guard let seen = sniffer.seen else {
            throw RemoteError.message("Nothing answered at \(host), port \(port). Check the address and port, that both Macs are on the same Wi-Fi, and that phone access is on in the other Mac's Settings.")
        }
        return seen
    }

    /// Finds which way the other Mac answers: straight to it first, then through its tunnel if it has one.
    /// A tunnel address the other Mac tells over the pinned connection is remembered.
    static func find(_ mac: RemoteMac, token: String) async -> (Reach, RemoteMac) {
        var mac = mac
        if let home = mac.homeURL {
            let pinner = Pinner(expected: mac.fingerprint)
            let session = URLSession(configuration: .ephemeral, delegate: pinner, delegateQueue: nil)
            defer { session.finishTasksAndInvalidate() }
            if let (status, body) = await ping(home, token: token, session: session, timeout: 2.5) {
                if status == 401 { return (.removed, mac) }
                if status == 200 {
                    if let told = body["remote"] as? String { mac.remote = told.hasPrefix("https://") ? told : nil }
                    return (.home(home), mac)
                }
            }
        }
        if let away = mac.awayURL {
            let session = URLSession(configuration: .ephemeral)
            defer { session.finishTasksAndInvalidate() }
            if let (status, _) = await ping(away, token: token, session: session, timeout: 8) {
                if status == 401 { return (.removed, mac) }
                if status == 200 { return (.away(away), mac) }
            }
        }
        return (.unreachable, mac)
    }

    private static func ping(_ base: URL, token: String, session: URLSession, timeout: TimeInterval) async -> (Int, [String: Any])? {
        var request = URLRequest(url: base.appendingPathComponent("m/ping"), timeoutInterval: timeout)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, response) = try? await session.data(for: request), let http = response as? HTTPURLResponse else { return nil }
        return (http.statusCode, ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]) ?? [:])
    }

    /// The cookie that carries this Mac's token to the other Mac's door. Only the app sets it: HttpOnly keeps it
    /// out of the page's scripts, Secure keeps it to the encrypted connection, Strict keeps other sites from using it.
    static func cookie(for url: URL, token: String) -> HTTPCookie? {
        guard let host = url.host else { return nil }
        return HTTPCookie(properties: [
            .name: "kb_device", .value: token, .domain: host, .path: "/", .secure: "TRUE",
            HTTPCookiePropertyKey("HttpOnly"): "TRUE", .sameSitePolicy: HTTPCookieStringPolicy.sameSiteStrict,
        ])
    }
}
