import Foundation

struct Bot: Codable, Identifiable, Hashable {
    let id: String
    let name: String
    let color: String
    let shape: String
    let label: String
    let primary: Bool
    let hidden: Bool
    let running: Bool
    let queued: Int
    let attention: Bool
    let preview: String
    let lastTs: Double
    let unread: Bool
}

struct ChatItem: Codable, Identifiable, Hashable {
    let id: String
    let botId: String
    let ts: Double
    let kind: String
    var text: String?
    var origin: String?
    var label: String?
    var via: String?
    var tool: String?
    var summary: String?
    var status: String?
    var title: String?
    var reason: String?
    var warning: String?
    var site: String?
}

struct StateResponse: Codable { let bots: [Bot] }
struct BotResponse: Codable { let bot: Bot; let items: [ChatItem] }
struct PairResponse: Codable { let token: String }
struct ErrorResponse: Codable { let error: String }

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
    let item: ChatItem?
    let running: Bool?
    let kind: String?
    let text: String?
}

struct Connection: Codable, Equatable {
    var host: String
    var port: Int
    var fingerprint: String
}
