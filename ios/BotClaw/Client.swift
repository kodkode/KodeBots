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
    var mismatch = false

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

/// Which way this phone reaches the Mac: straight to it on the same network, or through the Mac's tunnel.
enum Reach: Equatable { case home, away }

/// Remembers which way works. Asked before every request; forgotten when a request cannot get through
/// or the phone changes network, so the next request finds out again.
private actor Way {
    var remote: String?
    private var route: Reach?
    private var finding: Task<Reach, Never>?

    init(remote: String?) { self.remote = remote }

    var known: Reach? { route }
    func forget() { route = nil }
    func set(remote: String?) { if remote != self.remote { self.remote = remote; route = nil } }

    func current(_ find: @escaping @Sendable () async -> Reach) async -> Reach {
        if let route { return route }
        if let finding { return await finding.value }
        let task = Task { await find() }
        finding = task
        let found = await task.value
        finding = nil
        route = found
        return found
    }
}

/// Where a whole file from the Mac is put on this phone, and who is told how much of it has come.
final class Landing: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let place: URL
    private let got: @Sendable (Int64) -> Void
    private var watch: NSKeyValueObservation?
    private var told: Int64 = 0

    init(place: URL, got: @escaping @Sendable (Int64) -> Void) { self.place = place; self.got = got }

    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        told = 0
        watch = task.observe(\.countOfBytesReceived) { [weak self] task, _ in
            // Told now and then, not for every packet: a large file comes in thousands of them.
            guard let self, task.countOfBytesReceived - self.told > 150_000 else { return }
            self.told = task.countOfBytesReceived
            self.got(self.told)
        }
    }
}

/// Talks to the Mac's phone door. Every request carries this phone's token.
///
/// At home the phone connects straight to the Mac and insists on the certificate it learned at pairing.
/// Away, if the Mac has a tunnel address, the phone uses that instead: an ordinary web address, checked the
/// ordinary way. The token is the same either way, and only the Mac, over the pinned connection, can tell
/// this phone what the tunnel address is.
final class Client: @unchecked Sendable {
    let connection: Connection
    private let token: String?
    private let session: URLSession       // home: pinned to the Mac's own certificate
    private let far: URLSession           // away: through the tunnel
    private let pinner: Pinner
    private let way: Way

    init(connection: Connection, token: String?) {
        self.connection = connection
        self.token = token
        pinner = Pinner(expected: connection.fingerprint)
        way = Way(remote: connection.remote)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 60 * 60 * 24
        config.waitsForConnectivity = false
        session = URLSession(configuration: config, delegate: pinner, delegateQueue: nil)
        far = URLSession(configuration: config)
    }

    /// Which way requests are going now, finding out first if that is not known.
    func route() async -> Reach {
        await way.current { [connection, token, way, far] in
            // Without a tunnel address there is only one way.
            guard let remote = await way.remote else { return .home }
            // Ask both ways at once and go with whichever answers first, so being away never waits on home.
            return await withTaskGroup(of: Reach?.self) { group in
                group.addTask {   // home: a quick, pinned question; any answer from the real Mac counts
                    let pinner = Pinner(expected: connection.fingerprint)
                    let probe = URLSession(configuration: .ephemeral, delegate: pinner, delegateQueue: nil)
                    defer { probe.invalidateAndCancel() }
                    guard let url = URL(string: "https://\(connection.host):\(connection.port)/m/ping") else { return nil }
                    var request = URLRequest(url: url)
                    request.timeoutInterval = 2.5
                    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
                    return (try? await probe.data(for: request)) != nil ? .home : nil
                }
                group.addTask {   // away: the same question through the tunnel
                    guard let url = URL(string: remote + "/m/ping") else { return nil }
                    var request = URLRequest(url: url)
                    request.timeoutInterval = 10
                    if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
                    return (try? await far.data(for: request)) != nil ? .away : nil
                }
                for await answer in group {
                    if let answer { group.cancelAll(); return answer }
                }
                return .away
            }
        }
    }

    /// Find out again which way works: after the phone changed network, or came back to the front.
    /// Returns true if the answer changed.
    @discardableResult
    func recheck() async -> Bool {
        let before = await way.known
        await way.forget()
        return await route() != before
    }

    /// The tunnel address the Mac told this phone about, or nil if it has none.
    func setRemote(_ remote: String?) async { await way.set(remote: remote) }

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

    private func request(_ method: String, _ path: String, body: [String: Any]? = nil, by route: Reach = .home) async throws -> URLRequest {
        var base = "https://\(connection.host):\(connection.port)"
        if route == .away, let remote = await way.remote { base = remote }
        guard let url = URL(string: base + path) else { throw ClientError.message("That address is not valid.") }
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
        try decode(try await perform(method, path, body: body), as: type)
    }

    /// Bytes to the Mac (a photo, a file, a Bot's picture), over the same connection as everything else.
    func upload<T: Decodable>(_ method: String, _ path: String, data: Data, as type: T.Type = EmptyResponse.self) async throws -> T {
        try decode(try await perform(method, path, sending: data), as: type)
    }

    /// A request that answers with bytes rather than JSON, such as speech made on the Mac.
    func fetch(_ method: String, _ path: String, body: [String: Any]) async throws -> Data { try await perform(method, path, body: body) }
    /// The raw answer to a GET, for passing on as it is (a Bot template to share).
    func get(_ path: String) async throws -> Data { try await perform("GET", path) }

    /// Bytes from the Mac: a Bot's picture, or the picture of what its browser shows.
    func bytes(_ path: String) async throws -> Data { try await perform("GET", path) }

    /// One whole file from the Mac, written to `place` as it comes in, so a large one is never held in memory.
    /// Cancelling the task that waits for it stops the download.
    func download(_ path: String, to place: URL, got: @escaping @Sendable (Int64) -> Void) async throws {
        _ = try await perform("GET", path, landing: Landing(place: place, got: got))
    }

    private func decode<T: Decodable>(_ data: Data, as type: T.Type) throws -> T {
        if T.self == EmptyResponse.self { return EmptyResponse() as! T }
        return try JSONDecoder().decode(T.self, from: data)
    }

    /// What went wrong on one attempt, and whether the request can safely be tried the other way.
    private struct Failed: Error { let error: Error; let unsent: Bool; let unreachable: Bool }

    /// One request, with whatever went wrong put in plain words. Returns what the Mac answered.
    /// If the way it went does not get through and there is another, it finds out which way works and
    /// tries again: always for a request that only reads, and for one that changes something only when
    /// the first attempt never reached the Mac, so nothing is ever sent twice.
    private func perform(_ method: String, _ path: String, body: [String: Any]? = nil, sending data: Data? = nil, landing: Landing? = nil) async throws -> Data {
        let first = await route()
        do { return try await attempt(first, method, path, body: body, sending: data, landing: landing) }
        catch let failed as Failed {
            guard failed.unreachable, await way.remote != nil else { throw failed.error }
            await way.forget()
            let second = await route()
            guard second != first, failed.unsent || method == "GET" else { throw failed.error }
            do { return try await attempt(second, method, path, body: body, sending: data, landing: landing) }
            catch let again as Failed { throw again.error }
        }
    }

    private func attempt(_ route: Reach, _ method: String, _ path: String, body: [String: Any]?, sending data: Data?, landing: Landing?) async throws -> Data {
        var request = try await request(method, path, body: body, by: route)
        if landing != nil { request.timeoutInterval = 120 }   // how long nothing may arrive; the whole file can take longer
        if data != nil { request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type") }
        let session = route == .home ? self.session : far
        let unreachable = await way.remote == nil
            ? "Could not reach your Mac. Check that it is awake, KodeBots is running, and this phone is on the same Wi-Fi."
            : "Could not reach your Mac. Check that it is awake and KodeBots is running there, and that this phone is online."
        let answer: Data, response: URLResponse
        var landed: URL?
        defer { if let landed { try? FileManager.default.removeItem(at: landed) } }   // nothing is there once it is moved
        do {
            if let landing {
                let (file, said) = try await session.download(for: request, delegate: landing)
                (landed, response) = (file, said)
                // A refusal is a few words where the file would have been.
                answer = (said as? HTTPURLResponse)?.statusCode == 200 ? Data() : (try? Data(contentsOf: file)) ?? Data()
            } else if let data { (answer, response) = try await session.upload(for: request, from: data) }
            else { (answer, response) = try await session.data(for: request) }
        } catch {
            let code = (error as? URLError)?.code
            if landing != nil, let code, [.cannotCreateFile, .cannotWriteToFile, .cannotMoveFile, .cannotCloseFile].contains(code) {
                throw Failed(error: ClientError.message(Self.noRoom), unsent: false, unreachable: false)
            }
            if code == .cancelled {
                // A refused certificate and a request the app itself gave up on (a screen closed) both arrive as
                // "cancelled". Only the first is worth telling anyone about.
                guard route == .home, pinner.mismatch else { throw CancellationError() }
                pinner.mismatch = false
                throw Failed(error: ClientError.message("The Mac's identity did not match the one this phone was paired with. Pair again from Settings on the Mac."), unsent: true, unreachable: true)
            }
            // These mean no connection was ever made, so the Mac saw nothing of this request.
            let unsent: Set<URLError.Code> = [.cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .notConnectedToInternet, .secureConnectionFailed,
                                              .internationalRoamingOff, .dataNotAllowed]
            throw Failed(error: ClientError.unreachable(unreachable), unsent: code.map(unsent.contains) ?? false, unreachable: true)
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            // Through the tunnel, these come from Cloudflare when it cannot get to the Mac: the Mac itself said nothing.
            if route == .away, [502, 503, 504, 521, 522, 523, 524, 530].contains(status) {
                throw Failed(error: ClientError.unreachable(unreachable), unsent: status != 504 && status != 524, unreachable: true)
            }
            if landing != nil, status == 413 { throw Failed(error: ClientError.message(Self.tooLarge), unsent: false, unreachable: false) }
            let message = (try? JSONDecoder().decode(ErrorResponse.self, from: answer))?.error
            if status == 401 { throw Failed(error: ClientError.message(message ?? "This phone is no longer paired."), unsent: false, unreachable: false) }
            throw Failed(error: ClientError.message(message ?? "The Mac answered with an error (\(status))."), unsent: false, unreachable: false)
        }
        if let landing, let landed {
            do { try FileManager.default.moveItem(at: landed, to: landing.place) }
            catch { throw Failed(error: ClientError.message(Self.noRoom), unsent: false, unreachable: false) }
        }
        return answer
    }
    static let tooLarge = "This file is over 100 MB, so it can only be opened on the Mac."
    private static let noRoom = "The file could not be kept on this iPhone. It may be out of space."

    /// The Mac's live stream of changes. Ends when the connection drops; the caller reconnects.
    func events() -> AsyncThrowingStream<LiveEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let route = await self.route()
                    let session = route == .home ? self.session : self.far
                    let (bytes, response) = try await session.bytes(for: try await self.request("GET", "/m/events", by: route))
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

    func invalidate() { session.invalidateAndCancel(); far.invalidateAndCancel() }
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
