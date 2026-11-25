import Foundation

// What the Mac sends. The phone asks the same routes as the Mac's own interface ("/m/api/..."), so these
// mirror web/src/api.ts. Only the parts this app shows are read.

extension KeyedDecodingContainer {
    /// Yes/no values come as true/false or, straight from the Mac's database, as 1/0.
    func flag(_ key: Key) -> Bool {
        if let value = try? decode(Bool.self, forKey: key) { return value }
        if let value = try? decode(Double.self, forKey: key) { return value != 0 }
        return false
    }
    func text(_ key: Key) -> String { (try? decode(String.self, forKey: key)) ?? "" }
    func number(_ key: Key) -> Double { (try? decode(Double.self, forKey: key)) ?? 0 }
}

/// A list in which an entry this app cannot read is skipped, so one odd item never blanks a whole screen.
struct LenientList<Element: Decodable>: Decodable {
    var values: [Element] = []
    init(from decoder: Decoder) throws {
        var list = try decoder.unkeyedContainer()
        while !list.isAtEnd {
            if let value = try? list.decode(Element.self) { values.append(value) } else { _ = try? list.decode(Skipped.self) }
        }
    }
    private struct Skipped: Decodable { init(from decoder: Decoder) throws {} }
}

struct Bot: Identifiable, Hashable {
    let id: String
    let name: String
    let color: String
    let shape: String
    let label: String
    let section: String
    let primary: Bool
    let pinned: Bool
    let hidden: Bool
    let running: Bool
    let queued: Int
    let attention: Bool
    let preview: String
    let lastTs: Double
    let unread: Bool
}

extension Bot: Decodable {
    enum CodingKeys: String, CodingKey {
        case id, name, color, shape, label, section, pinned, hidden, running, queued, attention, preview, lastTs, unread
        case primary = "is_primary"
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name).trimmingCharacters(in: .whitespacesAndNewlines)   // the Mac stores names as typed
        color = c.text(.color); shape = c.text(.shape); label = c.text(.label); section = c.text(.section)
        primary = c.flag(.primary); pinned = c.flag(.pinned); hidden = c.flag(.hidden)
        running = c.flag(.running); queued = Int(c.number(.queued)); attention = c.flag(.attention)
        preview = c.text(.preview); lastTs = c.number(.lastTs); unread = c.flag(.unread)
    }
}

struct GroupChat: Identifiable, Hashable {
    let id: String
    let name: String
    let memberIds: [String]
    let running: Bool
    let preview: String
    let lastTs: Double
    let unread: Bool
}

extension GroupChat: Decodable {
    enum CodingKeys: String, CodingKey { case id, name, memberIds, running, preview, lastTs, unread }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name).trimmingCharacters(in: .whitespacesAndNewlines)
        memberIds = (try? c.decode([String].self, forKey: .memberIds)) ?? []
        running = c.flag(.running); preview = c.text(.preview); lastTs = c.number(.lastTs); unread = c.flag(.unread)
    }
}

/// One row of a conversation. What it carries depends on its kind: a message has text, a tool step has a
/// summary and output, an approval has a title and a status.
struct ChatItem: Identifiable, Hashable {
    let id: String
    let botId: String
    var groupId = ""
    let ts: Double
    let kind: String
    var text: String?
    var origin: String?
    var routineName: String?
    var from: String?
    var to: String?
    var via: String?
    var tool: String?
    var summary: String?
    var status: String?
    var title: String?
    var reason: String?
    var warning: String?
    var site: String?
    var output: String?
    var outputTruncated = false
    var files: [String] = []
}

extension ChatItem: Decodable {
    enum CodingKeys: String, CodingKey {
        case id, ts, kind, data
        case botId = "bot_id", groupId = "group_id"
    }
    enum DataKeys: String, CodingKey {
        case text, origin, routineName, from, to, via, tool, summary, status, title, reason, warning, site, output, outputTruncated, files
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(String.self, forKey: .kind)
        botId = c.text(.botId)
        groupId = c.text(.groupId)
        ts = c.number(.ts)
        // "data" is whatever the Mac stored for this kind of item, so each part is read on its own:
        // a missing or oddly typed one is left empty and the row still shows.
        guard let d = try? c.nestedContainer(keyedBy: DataKeys.self, forKey: .data) else { return }
        func string(_ key: DataKeys) -> String? { try? d.decode(String.self, forKey: key) }
        text = string(.text); origin = string(.origin); routineName = string(.routineName); from = string(.from); to = string(.to)
        via = string(.via); tool = string(.tool); summary = string(.summary); status = string(.status); title = string(.title)
        reason = string(.reason); warning = string(.warning); site = string(.site); output = string(.output)
        outputTruncated = d.flag(.outputTruncated)
        files = (try? d.decode([String].self, forKey: .files)) ?? []
    }
}

struct StateResponse: Decodable {
    let bots: LenientList<Bot>
    let groups: LenientList<GroupChat>?
}
struct BotResponse: Decodable {
    let bot: Bot
    let items: LenientList<ChatItem>
    /// True when the chat has older items than the ones sent.
    let more: Bool?
}
struct PairResponse: Decodable { let token: String }
struct ErrorResponse: Decodable { let error: String }

/// What the Mac shows as a QR code when pairing.
struct PairingPayload: Codable {
    let host: String
    let port: Int
    let fp: String
    let code: String
}

/// One event from the Mac's live stream.
struct LiveEvent: Decodable {
    let type: String
    let botId: String?
    /// Set when the event belongs to a group chat's turn, not to the Bot's own chat.
    let groupId: String?
    let item: ChatItem?
    let running: Bool?
    let kind: String?
    let text: String?

    enum CodingKeys: String, CodingKey { case type, botId, groupId, item, running, kind, text }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        botId = try? c.decode(String.self, forKey: .botId)
        groupId = try? c.decode(String.self, forKey: .groupId)
        item = try? c.decode(ChatItem.self, forKey: .item)
        running = try? c.decode(Bool.self, forKey: .running)
        kind = try? c.decode(String.self, forKey: .kind)
        text = try? c.decode(String.self, forKey: .text)
    }
}

struct Connection: Codable, Equatable {
    var host: String
    var port: Int
    var fingerprint: String
}
