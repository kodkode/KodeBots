import Foundation
import SwiftUI
import UIKit

@MainActor
final class AppModel: ObservableObject {
    @Published var connection: Connection?
    @Published var bots: [Bot] = []
    @Published var groups: [GroupChat] = []
    @Published var items: [String: [ChatItem]] = [:]
    /// Chats that have older messages than the ones loaded.
    @Published var more: [String: Bool] = [:]
    @Published var streaming: [String: String] = [:]
    @Published var activity: [String: String] = [:]
    @Published var online = false
    @Published var error: String?

    private var client: Client?
    private var eventTask: Task<Void, Never>?

    init() {
        if let data = UserDefaults.standard.data(forKey: "connection"),
           let saved = try? JSONDecoder().decode(Connection.self, from: data), let token = TokenStore.load() {
            connect(saved, token: token)
        }
        #if DEBUG
        // For automated checks in the simulator: pair from launch arguments instead of the pairing screen.
        //   -pairHost 127.0.0.1 -pairPort 8800 -pairCode ABC -pairFP <fingerprint>
        let d = UserDefaults.standard
        if connection == nil, let host = d.string(forKey: "pairHost"), let code = d.string(forKey: "pairCode"), let fp = d.string(forKey: "pairFP") {
            Task { do { try await pair(host: host, port: d.integer(forKey: "pairPort"), fingerprint: fp, code: code) } catch { self.error = error.localizedDescription } }
        }
        #endif
    }

    var isPaired: Bool { connection != nil }

    private func connect(_ connection: Connection, token: String) {
        self.connection = connection
        client = Client(connection: connection, token: token)
        listen()
        Task { await refresh() }
    }

    /// Pair with the Mac: the code is used once, and the Mac answers with this phone's own token.
    func pair(host: String, port: Int, fingerprint: String, code: String) async throws {
        let connection = Connection(host: host, port: port, fingerprint: fingerprint.lowercased())
        let probe = Client(connection: connection, token: nil)
        defer { probe.invalidate() }
        let answer = try await probe.send("POST", "/m/pair", body: ["code": code, "name": UIDevice.current.name], as: PairResponse.self)
        // If the token cannot be stored, the phone would silently forget the pairing at the next launch. Say so now.
        guard TokenStore.save(answer.token) else {
            throw ClientError.message("Paired, but this phone could not store the pairing securely, so it would be forgotten. Remove this phone on the Mac and try again.")
        }
        UserDefaults.standard.set(try JSONEncoder().encode(connection), forKey: "connection")
        connect(connection, token: answer.token)
    }

    func unpair() {
        eventTask?.cancel()
        client?.invalidate()
        client = nil
        TokenStore.clear()
        UserDefaults.standard.removeObject(forKey: "connection")
        connection = nil
        bots = []; items = [:]; streaming = [:]; online = false
    }

    func refresh() async {
        guard let client else { return }
        do {
            let state = try await client.send("GET", "/m/api/state", as: StateResponse.self)
            bots = state.bots.values
            groups = state.groups?.values ?? []
            online = true
        } catch { report(error) }
    }

    func open(_ botId: String) async {
        guard let client else { return }
        do {
            let answer = try await client.send("GET", "/m/api/bots/\(botId)?limit=\(pageSize)", as: BotResponse.self)
            items[botId] = answer.items.values
            more[botId] = answer.more ?? false
            if let i = bots.firstIndex(where: { $0.id == botId }) { bots[i] = answer.bot }
            _ = try? await client.send("POST", "/m/api/bots/\(botId)/read", body: [:])   // opening a chat reads it
            #if DEBUG
            if UserDefaults.standard.bool(forKey: "demoChat") { items[botId, default: []] += Self.demoItems(botId) }
            #endif
        } catch { report(error) }
    }

    #if DEBUG
    /// For looking at the design: "-demoChat 1" adds one of every kind of row to an opened chat,
    /// so each can be checked in the simulator without staging it on the Mac. Nothing is sent anywhere.
    private static func demoItems(_ botId: String) -> [ChatItem] {
        let now = Date().timeIntervalSince1970 * 1000
        func item(_ n: Double, _ kind: String, text: String? = nil, origin: String? = nil, label: String? = nil, tool: String? = nil,
                  summary: String? = nil, status: String? = nil, title: String? = nil, reason: String? = nil, warning: String? = nil, site: String? = nil) -> ChatItem {
            ChatItem(id: "demo-\(Int(n))", botId: botId, ts: now + n, kind: kind, text: text, origin: origin, routineName: label, tool: tool,
                     summary: summary, status: status, title: title, reason: reason, warning: warning, site: site)
        }
        return [
            item(1, "user", text: "What needs me today?", origin: "chat"),
            item(2, "assistant", text: "Morning. Here's what actually needs you today:\n\n1. **Confirm the dentist.** They sent a reminder for 3:30 (from email).\n2. **Pick up the dry cleaning.** Ready since yesterday.\n3. **Two birthday gifts.** Still need ordering if you want them by the weekend.\n\n## Later this week\n\n- Renew the *car insurance* ([quote](https://example.com))\n- Reply to Dana\n  - she asked about Friday\n\n> Nothing here is urgent before noon.\n\n```\nnpm run report -- --week 48\n```"),
            item(3, "user", text: "Check the inbox every weekday at 8 and draft replies.", origin: "routine", label: "Morning inbox"),
            item(4, "tool", tool: "shell", summary: "git status --short", status: "done"),
            item(5, "tool", tool: "browser_open", summary: "https://example.com/login", status: "error"),
            item(6, "approval", origin: "chat", summary: "rm -rf build && npm run release", status: "pending", title: "run a command",
                 reason: "It needs to rebuild before publishing.", warning: "This deletes the build folder first."),
            item(7, "approval", status: "deny", title: "send an email"),
            item(8, "secure_form", status: "pending", site: "acme.zendesk.com"),
            item(9, "error", text: "The model did not answer: the daily cap was reached."),
        ]
    }
    #endif

    /// How much of a chat is fetched at a time. "-pageSize 5" makes it small, to try paging on a short chat.
    private var pageSize: Int {
        #if DEBUG
        let chosen = UserDefaults.standard.integer(forKey: "pageSize")
        if chosen > 0 { return chosen }
        #endif
        return 200
    }

    /// The part of a long chat before what is loaded, a page at a time.
    func loadEarlier(_ botId: String) async {
        guard let client, let first = items[botId]?.first else { return }
        do {
            let answer = try await client.send("GET", "/m/api/bots/\(botId)?limit=\(pageSize)&before=\(Int(first.ts))&beforeId=\(first.id)", as: BotResponse.self)
            items[botId] = answer.items.values + (items[botId] ?? [])
            more[botId] = answer.more ?? false
        } catch { report(error) }
    }

    /// Change how a Bot is listed: its name, whether it is pinned or hidden, its section.
    func update(_ bot: Bot, _ changes: [String: Any]) async { await act("PATCH", "/m/api/bots/\(bot.id)", changes) }
    func makePrimary(_ bot: Bot) async { await act("POST", "/m/api/bots/\(bot.id)/primary") }
    func duplicate(_ bot: Bot) async { await act("POST", "/m/api/bots/\(bot.id)/duplicate") }
    func delete(_ bot: Bot) async {
        await act("DELETE", "/m/api/bots/\(bot.id)")
        items[bot.id] = nil
    }
    /// Start a new conversation with a Bot. Its memory carries over; the Mac refuses while the Bot is working.
    func newChat(_ botId: String) async {
        await act("POST", "/m/api/bots/\(botId)/reset")
        await open(botId)
    }

    private func act(_ method: String, _ path: String, _ body: [String: Any] = [:]) async {
        guard let client else { return }
        do {
            _ = try await client.send(method, path, body: method == "DELETE" ? nil : body)
            await refresh()
        } catch { report(error) }
    }

    func send(_ text: String, to botId: String) async {
        guard let client else { return }
        do { _ = try await client.send("POST", "/m/api/bots/\(botId)/messages", body: ["text": text]) } catch { report(error) }
    }

    func stop(_ botId: String) async {
        guard let client else { return }
        do { _ = try await client.send("POST", "/m/api/bots/\(botId)/stop", body: [:]) } catch { report(error) }
    }

    func decide(_ itemId: String, allow: Bool) async {
        guard let client else { return }
        do { _ = try await client.send("POST", "/m/api/approvals/\(itemId)", body: ["decision": allow ? "once" : "deny"]) } catch { report(error) }
    }

    private func report(_ error: Error) {
        if error is CancellationError { return }   // a request the app dropped itself, for example when a screen closed
        online = false
        let message = error.localizedDescription
        if message.contains("no longer paired") || message.contains("not paired") { unpair() }
        self.error = message
    }

    /// Follow the Mac's live stream; if it drops, try again every few seconds.
    private func listen() {
        eventTask?.cancel()
        eventTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let client = self?.client else { return }
                do {
                    for try await event in client.events() { self?.apply(event) }
                } catch {}
                if Task.isCancelled { return }
                self?.online = false
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                await self?.refresh()
            }
        }
    }

    private func apply(_ event: LiveEvent) {
        online = true
        guard let botId = event.botId else { return }
        // Group chats arrive on the same stream. Their turns do not belong in a Bot's own chat.
        if let group = event.groupId, !group.isEmpty { if event.type == "status" { Task { await refresh() } }; return }
        switch event.type {
        case "item":
            guard let item = event.item else { return }
            guard item.groupId.isEmpty else { Task { await refresh() }; return }
            var list = items[botId] ?? []
            if let i = list.firstIndex(where: { $0.id == item.id }) { list[i] = item } else { list.append(item) }
            if items[botId] != nil { items[botId] = list }
            if item.kind == "assistant" { streaming[botId] = nil }
            if ["assistant", "user", "approval", "error"].contains(item.kind) { Task { await refresh() } }
        case "delta":
            if event.kind == "clear" { streaming[botId] = nil }
            else if event.kind == "text", let text = event.text { streaming[botId, default: ""] += text }
        case "activity":
            activity[botId] = event.text
        case "status":
            if event.running == false { streaming[botId] = nil; activity[botId] = nil }
            Task { await refresh() }
        default: break
        }
    }
}
