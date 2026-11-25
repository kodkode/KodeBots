import Foundation
import CryptoKit
import Security

enum ClientError: LocalizedError {
    /// The Mac answered, and said no.
    case message(String)
    /// The Mac could not be reached at all.
    case unreachable(String)
    var errorDescription: String? {
        switch self { case .message(let text), .unreachable(let text): text }
    }
}

/// Checks that the server on the other end is the Mac this phone was paired with.
/// The Mac's certificate is one it made itself, so the usual chain of trust says nothing about it.
/// What identifies it is the SHA-256 fingerprint of that certificate, learned at pairing. Anything else is refused.
final class Pinner: NSObject, URLSessionDelegate {
    private let expected: String?      // nil while pairing by hand: look at the certificate, trust nothing yet
    private(set) var seen: String?
    /// True once a server at the Mac's address showed a different certificate from the paired one.
    private(set) var mismatch = false

    init(expected: String?) { self.expected = expected?.lowercased() }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              let leaf = chain.first else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let der = SecCertificateCopyData(leaf) as Data
        let fingerprint = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
        seen = fingerprint
        if let expected, expected == fingerprint {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            if expected != nil { mismatch = true }
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }
}

/// Talks to the Mac's phone door. Every request carries this phone's token.
final class Client {
    let connection: Connection
    private let token: String?
    private let session: URLSession
    private let pinner: Pinner

    init(connection: Connection, token: String?) {
        self.connection = connection
        self.token = token
        pinner = Pinner(expected: connection.fingerprint)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60 * 60 * 24
        config.waitsForConnectivity = false
        session = URLSession(configuration: config, delegate: pinner, delegateQueue: nil)
    }

    /// The fingerprint of whatever answers at this address, without trusting it. Used when pairing by hand,
    /// so the user can compare it with what the Mac shows.
    static func fingerprint(host: String, port: Int) async throws -> String {
        let pinner = Pinner(expected: nil)
        let session = URLSession(configuration: .ephemeral, delegate: pinner, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        guard let url = URL(string: "https://\(host):\(port)/m/api/state") else { throw ClientError.message("That address is not valid.") }
        var request = URLRequest(url: url)
        request.timeoutInterval = 10
        _ = try? await session.data(for: request)   // always refused: we only want to see the certificate
        guard let seen = pinner.seen else {
            throw ClientError.message("Nothing answered at \(host), port \(port). Check that phone access is switched on in KodeBots on the Mac, and that this phone is on the same Wi-Fi.")
        }
        return seen
    }

    private func request(_ method: String, _ path: String, body: [String: Any]? = nil) throws -> URLRequest {
        guard let url = URL(string: "https://\(connection.host):\(connection.port)\(path)") else { throw ClientError.message("That address is not valid.") }
        var request = URLRequest(url: url)
        request.httpMethod = method
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return request
    }

    func send<T: Decodable>(_ method: String, _ path: String, body: [String: Any]? = nil, as type: T.Type = EmptyResponse.self) async throws -> T {
        try decode(try await perform(try request(method, path, body: body)), as: type)
    }

    /// Bytes to the Mac (a photo, a file, a Bot's picture), over the same pinned connection as everything else.
    func upload<T: Decodable>(_ method: String, _ path: String, data: Data, as type: T.Type = EmptyResponse.self) async throws -> T {
        var request = try request(method, path)
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        return try decode(try await perform(request, sending: data), as: type)
    }

    /// Bytes from the Mac: a Bot's picture, or the picture of what its browser shows.
    func bytes(_ path: String) async throws -> Data { try await perform(try request("GET", path)) }

    private func decode<T: Decodable>(_ data: Data, as type: T.Type) throws -> T {
        if T.self == EmptyResponse.self { return EmptyResponse() as! T }
        return try JSONDecoder().decode(T.self, from: data)
    }

    /// One request, with whatever went wrong put in plain words. Returns what the Mac answered.
    private func perform(_ request: URLRequest, sending data: Data? = nil) async throws -> Data {
        let answer: Data, response: URLResponse
        do {
            if let data { (answer, response) = try await session.upload(for: request, from: data) }
            else { (answer, response) = try await session.data(for: request) }
        } catch {
            if (error as? URLError)?.code == .cancelled {
                // A refused certificate and a request the app itself gave up on (a screen closed) both arrive as
                // "cancelled". Only the first is worth telling anyone about.
                guard pinner.mismatch else { throw CancellationError() }
                throw ClientError.message("The Mac's identity did not match the one this phone was paired with. Pair again from Settings on the Mac.")
            }
            throw ClientError.unreachable("Could not reach your Mac. Check that it is awake, KodeBots is running, and this phone is on the same Wi-Fi.")
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ErrorResponse.self, from: answer))?.error
            if status == 401 { throw ClientError.message(message ?? "This phone is no longer paired.") }
            throw ClientError.message(message ?? "The Mac answered with an error (\(status)).")
        }
        return answer
    }

    /// The Mac's live stream of changes. Ends when the connection drops; the caller reconnects.
    func events() -> AsyncThrowingStream<LiveEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: try request("GET", "/m/events"))
                    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw ClientError.message("not connected") }
                    for try await line in bytes.lines where line.hasPrefix("data: ") {
                        if let event = try? JSONDecoder().decode(LiveEvent.self, from: Data(line.dropFirst(6).utf8)) { continuation.yield(event) }
                    }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func invalidate() { session.invalidateAndCancel() }
}

struct EmptyResponse: Decodable { init() {} }

/// The pairing token lives in the Keychain, on this device only.
enum TokenStore {
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.botclaw.ios", kSecAttrAccount as String: "pairing-token"]
    static func load() -> String? {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    @discardableResult
    static func save(_ token: String) -> Bool {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }
    static func clear() { SecItemDelete(query as CFDictionary) }
}
