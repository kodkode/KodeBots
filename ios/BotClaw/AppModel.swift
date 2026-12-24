import Foundation
import Network
import SwiftUI
import UIKit

@MainActor
final class AppModel: ObservableObject {
    @Published var connection: Connection?
    @Published var bots: [Bot] = []
    @Published var groups: [GroupChat] = []
    @Published var providers: [Provider] = []
    @Published var skills: [Skill] = []
    @Published var connectors: [Connector] = []
    /// Since when everything is stopped; nil when it is not. `canHold` is false with a Mac too old to know about it.
    @Published var held: Date?
    @Published var canHold = false
    @Published var templates: [Template] = []
    @Published var teams: [Team] = []
    @Published var claudeModels: [String] = []
    @Published var settings = MacSettings()
    /// What Details shows for a Bot, filled when its chat or details are opened.
    @Published var extras: [String: BotExtras] = [:]
    @Published var groupItems: [String: [ChatItem]] = [:]
    @Published var items: [String: [ChatItem]] = [:]
    /// Chats that have older messages than the ones loaded.
    @Published var more: [String: Bool] = [:]
    /// Messages that came in while the app was open and have not been drawn yet: a chat shows each of them
    /// arriving, once. Not published: nothing redraws when it changes.
    var fresh: Set<String> = []
    @Published var activity: [String: String] = [:]
    @Published var online = false
    /// Which way the Mac is being reached: straight to it at home, or through its tunnel from away.
    @Published var route: Reach?
    @Published var error: String?
    /// A short confirmation shown for a moment ("Copied").
    @Published var toast: Toast?
    func confirm(_ text: String, symbol: String = "checkmark") {
        Haptics.tap()
        withAnimation(.spring(response: 0.35, dampingFraction: 0.8)) { toast = Toast(text: text, symbol: symbol) }
    }
    /// Bots' pictures, by Bot and by when the picture was set, so a new picture is fetched and an old one is not.
    @Published var pictures: [String: UIImage] = [:]

    /// Whether the Mac can notify this phone while the app is closed (it has a push key).
    @Published var macCanPush = UserDefaults.standard.bool(forKey: "macCanPush")
    private var pushAddress: String?
    private var pushSaid: String?        // what the Mac was last told: an address, or "" for "none"
    private var pushTried = Date.distantPast
    /// The Mac has this phone's address and a key to use it with: it does the notifying, not this phone.
    var toldByMac: Bool { macCanPush && Notifier.wanted && pushSaid?.isEmpty == false }

    /// The chat on screen right now: a Bot's own, or a group's. Behind another screen it is not.
    var showing: String?
    var showingGroup: String?

    private var client: Client?
    private var eventTask: Task<Void, Never>?
    private let network = NWPathMonitor()
    private var lastNetwork: String?

    init() {
        // Joining or leaving Wi-Fi changes which way the Mac can be reached, so look again when that happens.
        network.pathUpdateHandler = { [weak self] path in
            let now = "\(path.status) \(path.availableInterfaces.map(\.name))"
            Task { @MainActor in
                guard let self else { return }
                let before = self.lastNetwork
                self.lastNetwork = now
                if before != nil, before != now { self.wake() }
            }
        }
        network.start(queue: .global(qos: .utility))
        if let data = UserDefaults.standard.data(forKey: "connection"),
           let saved = try? JSONDecoder().decode(Connection.self, from: data), let token = TokenStore.load() {
            connect(saved, token: token)
            // What the home screen last showed is shown again at once, while the Mac is being reached.
            if let last = HomeShelf.load() { bots = last.bots.values; groups = last.groups?.values ?? [] }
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
        defer { BotShelf.refreshShareKit() }   // the share extension works from a copy of this pairing
        self.connection = connection
        client = Client(connection: connection, token: token)
        listen()
        if Notifier.wanted { Push.register() }   // also after pairing again: unpairing stopped it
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
        // Stop the Mac notifying a phone that is no longer its own, and stop iOS delivering if the Mac never hears that.
        if let old = client {
            let told = pushSaid?.isEmpty == false
            Task { if told { _ = try? await old.send("DELETE", "/m/push", as: PushResponse.self) }; old.invalidate() }
        }
        Push.stop()
        Push.shared.address = nil
        Notifier.badge(0)
        pushSaid = nil; pushAddress = nil
        client = nil
        TokenStore.clear()
        UserDefaults.standard.removeObject(forKey: "connection")
        BotShelf.clear()
        HomeShelf.clear()
        FileCopy.sweep(before: .now)
        connection = nil
        bots = []; groups = []; items = [:]; groupItems = [:]; extras = [:]; fresh = []; online = false; route = nil
    }

    /// iOS said where Apple reaches this phone.
    func push(address: String?) {
        guard let address, address != pushAddress else { return }
        pushAddress = address
        Task { await syncPush(now: true) }
    }

    /// Keep the Mac's idea of this phone's notifications in step with the switch in Settings: hand over the
    /// address when it is on, take it back when it is off. Tried again later if the Mac cannot be reached.
    func syncPush(now: Bool = false) async {
        guard let client else { return }
        guard let want = Notifier.wanted ? pushAddress : "", want != pushSaid else { return }
        guard now || Date().timeIntervalSince(pushTried) > 60 else { return }
        pushTried = Date()
        guard let answer = try? await client.send(want.isEmpty ? "DELETE" : "PUT", "/m/push", body: want.isEmpty ? nil : ["address": want], as: PushResponse.self) else { return }
        pushSaid = want
        macCanPush = answer.push
        UserDefaults.standard.set(answer.push, forKey: "macCanPush")
    }

    /// The app came back to the front, or the phone changed network: find out again how the Mac can be
    /// reached, follow its live stream that way, and catch up.
    func wake() {
        guard let client else { return }
        Task {
            if await client.recheck() { listen() }
            await refresh()
            // What was said while the app was away, in the chat it comes back to.
            if let showing { await open(showing, going: false) }
            if let showingGroup { await openGroup(showingGroup, going: false) }
            await takeWaitingPhoneRequests()
        }
    }

    /// The Mac's tunnel address, as the Mac itself just said it over the pinned connection at home.
    private func learn(remote told: String, from client: Client) async {
        let remote = told.hasPrefix("https://") ? told : nil
        guard var connection, connection.remote != remote else { return }
        connection.remote = remote
        self.connection = connection
        if let data = try? JSONEncoder().encode(connection) { UserDefaults.standard.set(data, forKey: "connection") }
        BotShelf.refreshShareKit()
        await client.setRemote(remote)
    }

    func refresh() async {
        guard let client else { return }
        do {
            let answer = try await client.get("/m/api/state")
            let state = try JSONDecoder().decode(StateResponse.self, from: answer)
            HomeShelf.save(answer)
            bots = state.bots.values
            if BotShelf.save(bots) { KodeBotsShortcuts.updateAppShortcutParameters() }
            groups = state.groups?.values ?? []
            providers = state.providers?.values ?? []
            skills = state.skills?.values ?? []
            connectors = state.connectors?.values ?? []
            canHold = state.held != nil
            held = (state.held ?? 0) > 0 ? Date(timeIntervalSince1970: state.held! / 1000) : nil
            templates = state.templates?.values ?? []
            teams = state.teams?.values ?? []
            claudeModels = state.claudeModels ?? []
            if let settings = state.settings { self.settings = settings }
            online = true
            route = await client.route()
            // Only believed at home: there the answer provably comes from the paired Mac.
            if route == .home, let told = state.remote { await learn(remote: told, from: client) }
            await syncPush()
            Notifier.badge(bots.filter { !$0.hidden && ($0.unread || $0.attention) }.count + groups.filter(\.unread).count)
        } catch { report(error) }
    }

    /// Counts a chat as read when it is really in front of you. Going to it (`going`) also ends "Mark as unread";
    /// otherwise that holds, and nothing is asked of the Mac when there is nothing new.
    private func read(_ botId: String, going: Bool) async {
        guard let client, UIApplication.shared.applicationState != .background else { return }
        if !going { guard UIApplication.shared.applicationState == .active, showing == botId, (bots.first { $0.id == botId }?.readAt ?? 0) >= 0 else { return } }
        _ = try? await client.send("POST", "/m/api/bots/\(botId)/read", body: [:])
    }
    private func readGroup(_ id: String, going: Bool) async {
        guard let client, UIApplication.shared.applicationState != .background else { return }
        if !going { guard UIApplication.shared.applicationState == .active, showingGroup == id, (groups.first { $0.id == id }?.readAt ?? 0) >= 0 else { return } }
        _ = try? await client.send("POST", "/m/api/groups/\(id)/read", body: [:])
    }

    func open(_ botId: String, going: Bool = true) async {
        guard let client else { return }
        do {
            let answer = try await client.send("GET", "/m/api/bots/\(botId)?limit=\(pageSize)", as: BotResponse.self)
            items[botId] = answer.items.values
            more[botId] = answer.more ?? false
            keep(answer)
            await read(botId, going: going)   // opening a chat reads it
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
            item(2, "assistant", text: "Morning. Here's what actually needs you today:\n\n1. **Confirm the dentist.** They sent a reminder for 3:30 (from email).\n2. **Pick up the dry cleaning.** Ready since yesterday.\n3. **Two birthday gifts.** Still need ordering if you want them by the weekend.\n\n## Later this week\n\n- Renew the *car insurance* ([quote](https://example.com))\n- Reply to Dana\n  - she asked about Friday\n\n> Nothing here is urgent before noon.\n\n```\nnpm run report -- --week 48\n```\n\n| Model | Input | Output | Cache hit |\n|---|---:|---:|---:|\n| Claude **Opus** 5.5 | $4 | $20 | $0.20 |\n| Claude Sonnet 5.5 | $2 | $10 | $0.10 |\n\nAfter the table."),
            item(3, "user", text: "Check the inbox every weekday at 8 and draft replies.", origin: "routine", label: "Morning inbox"),
            item(4, "tool", tool: "shell", summary: "git status --short", status: "done"),
            item(5, "tool", tool: "browser_open", summary: "https://example.com/login", status: "error"),
            item(6, "approval", origin: "chat", summary: "rm -rf build && npm run release", status: "pending", title: "run a command",
                 reason: "It needs to rebuild before publishing.", warning: "This deletes the build folder first."),
            item(7, "approval", status: "deny", title: "send an email"),
            item(8, "secure_form", status: "pending", site: "acme.zendesk.com"),
            item(9, "error", text: "The model did not answer: the daily cap was reached."),
            ChatItem(id: "demo-10", botId: botId, ts: now + 10, kind: "question", text: "Which one should I book?", status: "pending",
                     options: ["The 9:40 direct flight", "The 7:15 with one stop, $80 less", "Neither, keep looking"]),
            ChatItem(id: "demo-11", botId: botId, ts: now + 11, kind: "question", text: "Send the summary to Dana too?", status: "answered", options: ["Yes", "No"], answer: "Yes"),
            ChatItem(id: "demo-12", botId: botId, ts: now + 12, kind: "suggestion", status: "pending", name: "Weekly flight prices",
                     prompt: "Check prices for Tel Aviv to London in March and tell me if they dropped.", scheduleText: "every Monday at 08:00",
                     why: "You asked for this three weeks in a row."),
            ChatItem(id: "demo-13", botId: botId, ts: now + 13, kind: "file", name: "q4-report.pdf", path: "reports/q4-report.pdf", size: 482_133, note: "The full report, with the charts."),
            ChatItem(id: "demo-14", botId: botId, ts: now + 14, kind: "call", seconds: 95,
                     lines: [CallLine(who: "you", text: "What is on my calendar tomorrow?"), CallLine(who: "bot", text: "Two things: the dentist at 3:30 and dinner with Dana at eight.")]),
        ]
    }
    #endif

    private func keep(_ answer: BotResponse) {
        if let i = bots.firstIndex(where: { $0.id == answer.bot.id }) { bots[i] = answer.bot }
        extras[answer.bot.id] = BotExtras(pages: answer.pages?.values ?? [], memory: answer.memory?.values ?? [], rules: answer.rules?.values ?? [],
                                         routines: answer.routines?.values ?? [], connectorIds: answer.connectorIds ?? [],
                                         browser: answer.browser ?? BrowserStatus())
    }

    // MARK: Pictures and files

    static func pictureKey(_ bot: Bot) -> String { "\(bot.id)-\(Int(bot.avatar))" }

    /// Fetch a Bot's picture once. It comes over the paired connection like everything else, not as a web image.
    func loadPicture(_ bot: Bot) async {
        let key = Self.pictureKey(bot)
        guard bot.avatar > 0, pictures[key] == nil, let client else { return }
        if let data = try? await client.bytes("/m/api/bots/\(bot.id)/avatar?v=\(Int(bot.avatar))"), let image = UIImage(data: data) { pictures[key] = image }
    }

    /// Give a Bot a picture. The Mac takes PNG or JPEG up to 2 MB, so the caller sends a small JPEG.
    func setPicture(_ bot: Bot, jpeg: Data) async {
        guard let client else { return }
        do {
            _ = try await client.upload("PUT", "/m/api/bots/\(bot.id)/avatar", data: jpeg)
            await refresh()
        } catch { report(error) }
    }

    /// Send one photo or file to the Mac, to go out with the next message. It lands in the workspace's uploads folder.
    func attach(_ botId: String, name: String, data: Data) async -> Uploaded? {
        guard let client else { return nil }
        let safe = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
        do { return try await client.upload("POST", "/m/api/bots/\(botId)/upload?name=\(safe)", data: data, as: Uploaded.self) }
        catch { report(error); return nil }
    }

    /// The bytes of an image in the workspace, or nil if it is not there (or is not an image).
    func workspaceImageData(_ path: String) async -> Data? {
        guard let client else { return nil }
        let query = path.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        return try? await client.bytes("/m/api/files/image?path=\(query)")
    }

    /// A whole file of the workspace, copied to `place` on this phone. The caller says what went wrong, where the
    /// file would have been; the Mac being out of reach is shown at the top of the screen as well.
    func download(_ path: String, to place: URL, got: @escaping @Sendable (Int64) -> Void) async throws {
        guard let client else { throw CancellationError() }
        do { try await client.download("/m/api/files/raw?path=\(FolderList.query(path))", to: place, got: got) }
        catch let error as ClientError {
            if case .unreachable = error { report(error) }
            throw error
        }
    }

    /// The latest picture of what a Bot's browser shows, or nil when there is none.
    /// The picture on a link card: a page a Bot's browser opened, as it looked then. Kept once loaded.
    func loadSeen(_ botId: String, _ name: String) async {
        let key = "seen:\(botId)/\(name)"
        guard pictures[key] == nil, let client, let data = try? await client.bytes("/m/api/bots/\(botId)/seen/\(name).jpg"),
              let picture = UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 708, height: 443)) else { return }
        pictures[key] = picture
    }

    func browserShot(_ botId: String) async -> UIImage? {
        guard let client, let data = try? await client.bytes("/m/api/bots/\(botId)/browser/shot") else { return nil }
        return UIImage(data: data)
    }

    /// A Bot's details again, after something under Details changed. The chat itself is left as it is.
    func reloadDetails(_ botId: String) async {
        guard let client else { return }
        do { keep(try await client.send("GET", "/m/api/bots/\(botId)?limit=1", as: BotResponse.self)) } catch { report(error) }
    }

    /// One request to the Mac that changes something, then the lists again. Returns nil, having shown the error, if it failed.
    @discardableResult
    func call<T: Decodable & Sendable>(_ method: String, _ path: String, _ body: [String: Any]? = [:], as type: T.Type = EmptyResponse.self, detailsOf botId: String? = nil, lost: String = "Not saved") async -> T? {
        guard let client else { return nil }
        do {
            let answer = try await client.send(method, "/m/api" + path, body: method == "DELETE" || method == "GET" ? nil : body, as: type)
            await refresh()
            if let botId { await reloadDetails(botId) }
            return answer
        } catch { report(error, lost: method == "GET" ? nil : lost); return nil }
    }

    /// One request that only reads, sent by itself (a Page's live values): no error is shown and nothing is reloaded.
    func quietly<T: Decodable & Sendable>(_ path: String, _ body: [String: Any], as type: T.Type) async -> T? {
        guard let client else { return nil }
        return try? await client.send("POST", "/m/api" + path, body: body, as: type)
    }

    /// A Bot as a template to share, as text: its job, look and routines, never its memory, chats or logins.
    func template(_ botId: String) async -> String? {
        guard let client else { return nil }
        do {
            let data = try await client.get("/m/api/bots/\(botId)/template")
            let object = try JSONSerialization.jsonObject(with: data)
            let pretty = try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
            return String(data: pretty, encoding: .utf8)
        } catch { report(error); return nil }
    }

    /// Read something from the Mac without changing anything.
    func fetch<T: Decodable & Sendable>(_ path: String, as type: T.Type) async -> T? {
        guard let client else { return nil }
        do { return try await client.send("GET", "/m/api" + path, as: type) } catch { report(error); return nil }
    }

    // MARK: Group chats

    func openGroup(_ id: String, going: Bool = true) async {
        guard let client else { return }
        do {
            groupItems[id] = try await client.send("GET", "/m/api/groups/\(id)", as: GroupResponse.self).items.values
            await readGroup(id, going: going)
        } catch { report(error) }
    }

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
    /// A copy takes the setup, Auto Review included, so copying a Bot that has it on is checked like switching it on.
    func duplicate(_ bot: Bot) async {
        if bot.autoReview, !(await Auth.confirm("Confirm copying \(bot.name).")) { return }
        await act("POST", "/m/api/bots/\(bot.id)/duplicate")
    }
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
        } catch { report(error, lost: "Not done") }
    }

    /// The Bot you last wrote to, and when: what a Live Activity is about if you leave while it works.
    private(set) var lastSentTo: String?
    private(set) var lastSentAt = Date()
    /// Hand the Mac the address of a Live Activity, or (with no address) take back every one this phone gave.
    func activityAddress(_ address: String, bot: String) async {
        guard let client else { return }
        _ = try? await client.send(address.isEmpty ? "DELETE" : "PUT", "/m/push/activity", body: address.isEmpty ? nil : ["address": address, "bot": bot], as: PushResponse.self)
    }

    /// Returns false, having shown the error, if the message did not go out, so the composer can keep what was typed.
    @discardableResult
    func send(_ text: String, files: [String] = [], to botId: String, replyTo: String? = nil) async -> Bool {
        guard let client else { return false }
        var body: [String: Any] = ["text": text, "files": files]
        if let replyTo { body["replyTo"] = replyTo }
        do { _ = try await client.send("POST", "/m/api/bots/\(botId)/messages", body: body); lastSentTo = botId; lastSentAt = Date(); return true }
        catch { report(error); return false }
    }

    /// Send one photo or file to the Mac for a group chat's next message.
    func attachToGroup(_ groupId: String, name: String, data: Data) async -> Uploaded? {
        guard let client else { return nil }
        let safe = name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
        do { return try await client.upload("POST", "/m/api/groups/\(groupId)/upload?name=\(safe)", data: data, as: Uploaded.self) }
        catch { report(error); return nil }
    }

    /// Answer a Bot's sign-in form, or close it. The login goes straight to the Mac, which types it into the page;
    /// it is not kept on this phone, and saving it to the vault is something only the Mac may do.
    func answerForm(_ itemId: String, username: String = "", password: String = "", cancel: Bool = false) async -> Bool {
        guard let client else { return false }
        let body: [String: Any] = cancel ? ["cancel": true] : ["username": username, "password": password]
        do { _ = try await client.send("POST", "/m/api/secure-forms/\(itemId)", body: body); return true }
        catch { report(error); return false }
    }

    func stop(_ botId: String) async {
        guard let client else { return }
        do { _ = try await client.send("POST", "/m/api/bots/\(botId)/stop", body: [:]) } catch { report(error, lost: "Not stopped") }
    }

    /// "Stop everything": every Bot stops now and no routine starts, until you resume.
    func hold(_ on: Bool) async {
        guard let client else { return }
        do { _ = try await client.send("POST", "/m/api/hold", body: ["on": on]); await refresh() }
        catch { report(error, lost: on ? "Not stopped" : "Not resumed") }
    }

    /// `edits` are your changes to a draft's editable fields; they are sent only with "allow".
    /// Returns whether the Mac took the answer.
    @discardableResult
    func decide(_ itemId: String, allow: Bool, edits: [String: String]? = nil) async -> Bool {
        guard let client else { return false }
        var body: [String: Any] = ["decision": allow ? "once" : "deny"]
        if allow, let edits, !edits.isEmpty { body["edits"] = edits }
        do { _ = try await client.send("POST", "/m/api/approvals/\(itemId)", body: body); return true } catch { report(error, lost: "Not answered"); return false }
    }

    /// Keep a draft of an outgoing message instead of sending it: it becomes a Page, with what was changed here.
    func saveDraft(_ itemId: String, edits: [String: String]) async {
        guard let client else { return }
        do { _ = try await client.send("POST", "/m/api/approvals/\(itemId)", body: ["decision": "save", "edits": edits]) } catch { report(error, lost: "Not saved") }
    }

    /// What a chat says over its message field when the Bot has no real model to think with, as on the Mac.
    /// Keys are only ever added on the Mac, so this says where; nil when there is nothing to say.
    func noModel(_ bot: Bot) -> String? {
        guard let p = providers.first(where: { $0.id == bot.providerId }) else { return nil }
        if p.kind == "mock" { return "\(bot.name) has no model yet. What it says and does here is a scripted example. Add a model key on your Mac, then choose its model under Details." }
        if ["anthropic", "openai", "xai", "openrouter"].contains(p.id), !p.hasKey { return "No key is saved for \(p.name), so \(bot.name) cannot answer. Add one on your Mac." }
        return nil
    }

    /// The connected apps this Bot uses that want you to sign in again. Signing in is done on the Mac, so a chat says that.
    func signInsNeeded(_ bot: Bot) -> String? { signInsNeeded([bot.id]) }
    /// The same for a group chat: the apps any of its Bots uses.
    func signInsNeeded(_ bots: [String]) -> String? {
        let names = connectors.filter { !Set($0.bots).isDisjoint(with: bots) && $0.state == "needs-sign-in" }.map(\.name)
        return names.isEmpty ? nil : "\(names.formatted(.list(type: .and))) \(names.count == 1 ? "wants" : "want") you to sign in, in KodeBots on your Mac."
    }

    /// `lost` is what did not happen, for something you asked for: said at once, since the line at the top may already be there.
    private func report(_ error: Error, lost: String? = nil) {
        if error is CancellationError { return }   // a request the app dropped itself, for example when a screen closed
        // The Mac being out of reach is not something to dismiss, and the app keeps trying by itself: a line at the
        // top of the screen says so (ConnectionBanner) for as long as it lasts. Only a real answer raises an alert.
        if case ClientError.unreachable = error {
            if online { Haptics.warn() }
            online = false
            if let lost { confirm("\(lost): can't reach your Mac", symbol: "wifi.slash") }
            return
        }
        let message = error.localizedDescription
        if message.contains("no longer paired") || message.contains("not paired") { unpair() }
        self.error = message
    }

    /// A Bot is waiting to use one of this phone's apps. Only a phone that is open in front of you takes it: the
    /// first one to claim it gets what is asked, does it, and sends back the result.
    private var phoneRequestsTaken: Set<String> = []
    private func takePhoneRequest(_ id: String) {
        guard let client, UIApplication.shared.applicationState == .active, !phoneRequestsTaken.contains(id) else { return }
        phoneRequestsTaken.insert(id)
        Task {
            guard let ask = try? await client.send("POST", "/m/api/phone-requests/\(id)/claim", body: [:], as: PhoneAsk.self) else { return }
            let result = await PhoneApps.shared.run(ask)
            _ = try? await client.send("POST", "/m/api/phone-requests/\(id)", body: ["ok": result.ok, "text": result.text])
        }
    }
    /// Requests made just before the app came to the front.
    private func takeWaitingPhoneRequests() async {
        guard let client, let open = try? await client.send("GET", "/m/api/phone-requests", as: OpenPhoneRequests.self) else { return }
        for one in open.requests { takePhoneRequest(one.id) }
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
                // The stream dropped. That is often the phone leaving or joining Wi-Fi, so see which way works now.
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                await client.recheck()
                await self?.refresh()
                if self?.online != true { try? await Task.sleep(nanoseconds: 2_000_000_000) }
            }
        }
    }

    private func apply(_ event: LiveEvent) {
        online = true
        if event.type == "phone_request" { if let id = event.id { takePhoneRequest(id) }; return }
        guard let botId = event.botId else { return }
        // Group chats arrive on the same stream. Their turns do not belong in a Bot's own chat.
        if let group = event.groupId, !group.isEmpty { if event.type == "status" { Task { if event.running == false { await readGroup(group, going: false) }; await refresh() } }; return }
        switch event.type {
        case "read":   // a chat was read, or marked as unread, here or in another app
            Task { await refresh() }
        case "removed":
            if let id = event.id { items[botId]?.removeAll { $0.id == id } }
        case "item":
            guard let item = event.item else { return }
            guard item.groupId.isEmpty else {
                if let list = groupItems[item.groupId] { groupItems[item.groupId] = placed(item, in: list) }
                Task { if item.kind == "assistant" { await readGroup(item.groupId, going: false) }; await refresh() }
                return
            }
            if let list = items[botId] { items[botId] = placed(item, in: list) }
            if item.kind == "approval" || item.kind == "secure_form" { LiveStatus.heard(botId: botId, phase: item.status == "pending" ? "needs" : "working") }
            Notifier.consider(item, bot: bots.first { $0.id == botId }, toldByMac: toldByMac)
            if ["assistant", "user", "approval", "secure_form", "error"].contains(item.kind) {
                Task { if item.kind == "assistant" || item.kind == "error" { await read(botId, going: false) }; await refresh() }
            }
        case "delta":
            // An answer is shown whole, when it is finished: the words on their way are not drawn.
            break
        case "activity":
            activity[botId] = event.text
        case "status":
            // The run you started is over: a later run of the same Bot (a routine, say) is not what you were waiting for.
            if event.running == false, lastSentTo == botId { lastSentTo = nil }
            if event.running == false { activity[botId] = nil; LiveStatus.heard(botId: botId, phase: event.outcome == "error" || event.outcome == "skipped" ? "problem" : event.outcome == "stopped" ? "stopped" : "done") }
            Task { if event.running == false { await read(botId, going: false) }; await refresh() }
        default: break
        }
    }

    /// An item that arrived live, in its place: a new one at the end, a changed one where it is. One with a new time
    /// (a message whose turn came) moves to the end.
    private func placed(_ item: ChatItem, in list: [ChatItem]) -> [ChatItem] {
        var list = list
        if let i = list.firstIndex(where: { $0.id == item.id }) {
            if list[i].ts == item.ts { list[i] = item } else { list.remove(at: i); list.append(item) }
        } else {
            list.append(item)
            if fresh.count > 60 { fresh.removeAll() }
            fresh.insert(item.id)
        }
        return list
    }
}

/// The home screen as the Mac last described it, kept on this phone so the app opens on your Bots at once instead
/// of on an empty page while it reaches the Mac. It is replaced by the Mac's answer as soon as that comes, and
/// removed when the phone is unpaired. Kept out of backups and unreadable until the phone is first unlocked.
enum HomeShelf {
    private static var file: URL? {
        guard let folder = try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true) else { return nil }
        return folder.appendingPathComponent("home.json")
    }
    @MainActor private static var saved: Data?

    /// Only the Bots and the group chats are kept: what the home screen draws. The Mac's settings, providers and
    /// connected apps are not written to the phone.
    @MainActor static func save(_ answer: Data) {
        guard answer != saved, let file else { return }
        saved = answer
        Task.detached(priority: .utility) {
            guard let whole = try? JSONSerialization.jsonObject(with: answer) as? [String: Any], let bots = whole["bots"] else { return }
            var kept: [String: Any] = ["bots": bots]
            if let groups = whole["groups"] { kept["groups"] = groups }
            guard let data = try? JSONSerialization.data(withJSONObject: kept) else { return }
            try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var target = file, keep = URLResourceValues()
            keep.isExcludedFromBackup = true
            try? target.setResourceValues(keep)
        }
    }

    /// No Bot is shown as working from memory: whether one is, only the Mac can say.
    static func load() -> StateResponse? {
        guard let file, let data = try? Data(contentsOf: file),
              var whole = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let bots = whole["bots"] as? [[String: Any]] {
            whole["bots"] = bots.map { bot in var bot = bot; bot["running"] = false; bot["queued"] = 0; bot["queuedOther"] = 0; return bot }
        }
        guard let calm = try? JSONSerialization.data(withJSONObject: whole) else { return nil }
        return try? JSONDecoder().decode(StateResponse.self, from: calm)
    }

    static func clear() {
        if let file { try? FileManager.default.removeItem(at: file) }
    }
}
