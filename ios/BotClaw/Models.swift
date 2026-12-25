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
    /// When its chat was last read; below zero when it was marked as unread by hand.
    var readAt = 0.0
    /// Of the queued jobs, the ones its chat does not show as a waiting message: other Bots' requests, webhooks, group turns.
    var queuedOther = 0
    // Its setup, shown and changed under Details.
    var job = ""
    var providerId = ""
    var model = ""
    var effort = "medium"
    var network = false
    var browser = false
    var notifications = true
    var autoReview = false
    /// The time zone its daily routines follow ("Europe/London"); "" is the Mac's.
    var timezone = ""
    /// When its picture was last set, or 0 when it has none and shows its coloured shape.
    var avatar: Double = 0
}

extension Bot: Decodable {
    enum CodingKeys: String, CodingKey {
        case id, name, color, shape, label, section, pinned, hidden, running, queued, attention, preview, lastTs, unread
        case job, model, effort, network, browser, notifications, avatar, timezone, queuedOther
        case readAt = "read_at", primary = "is_primary", providerId = "provider_id", autoReview = "auto_review"
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name).trimmingCharacters(in: .whitespacesAndNewlines)   // the Mac stores names as typed
        color = c.text(.color); shape = c.text(.shape); label = c.text(.label); section = c.text(.section)
        primary = c.flag(.primary); pinned = c.flag(.pinned); hidden = c.flag(.hidden)
        running = c.flag(.running); queued = Int(c.number(.queued)); attention = c.flag(.attention)
        preview = c.text(.preview); lastTs = c.number(.lastTs); unread = c.flag(.unread)
        job = c.text(.job); providerId = c.text(.providerId); model = c.text(.model)
        effort = c.text(.effort).isEmpty ? "medium" : c.text(.effort)
        network = c.flag(.network); browser = c.flag(.browser); notifications = c.flag(.notifications); autoReview = c.flag(.autoReview)
        avatar = c.number(.avatar)
        timezone = c.text(.timezone)
        readAt = c.number(.readAt); queuedOther = Int(c.number(.queuedOther))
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
    var readAt = 0.0
}

extension GroupChat: Decodable {
    enum CodingKeys: String, CodingKey { case id, name, memberIds, running, preview, lastTs, unread, readAt = "read_at" }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name).trimmingCharacters(in: .whitespacesAndNewlines)
        memberIds = (try? c.decode([String].self, forKey: .memberIds)) ?? []
        running = c.flag(.running); preview = c.text(.preview); lastTs = c.number(.lastTs); unread = c.flag(.unread)
        readAt = c.number(.readAt)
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
    /// "watch" when a routine that watches a page or an app started this message.
    var started: String?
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
    /// Workspace images this step saved or this reply names; the chat shows them.
    var pics: [String] = []
    /// Links in an answer to pages the Bot itself opened, shown as preview cards under it.
    var links: [LinkPreview] = []
    /// The person's reaction on this message ("👍"), if any.
    var reaction: String?
    /// A voice memo: its text is read aloud by the phone's own voice when played.
    var voice = false
    /// The earlier message this one answers, as a short quote.
    var replyTo: ReplyQuote?
    /// A question card: its choices, and the answer once given.
    var options: [String] = []
    var answer: String?
    /// A suggested routine: its name, what it would do, when, and why the Bot suggests it.
    var name: String?
    var prompt: String?
    var scheduleText: String?
    var why: String?
    /// A connected app's card: the connector's id on the Mac (empty when no app by that name is connected).
    var connector: String?
    /// A file card: where the file is in the workspace, its size, and a line about it.
    var path: String?
    var size: Double?
    var note: String?
    /// A voice chat that ended: how long it was, and what was said.
    var seconds: Double?
    var lines: [CallLine] = []
    /// An approval for an outgoing message carries its draft; `edited` says the user changed it before sending.
    var draft: [DraftField] = []
    /// The app a draft goes out through (the connector's name), shown at the top of its card.
    var app: String?
    var edited = false
    /// A card only the Mac may allow (it sets up something that then runs with no card). The phone can deny it.
    var macOnly = false
    /// An approval that "Always allow" (on the Mac) could cover. Some never can: unlocking a door asks every time.
    var canAlways = false
    /// Your message, written while the Bot worked: `waiting` for its turn, or `unsent` when the work was stopped before it.
    var waiting = false
    var unsent = false
    /// A waiting message the Bot takes in after the step it is on, without waiting for the rest ("Send now").
    var soon = false
    /// An error, or a run you stopped, that can be taken up again ("Try again", "Continue").
    var retry = false
    /// No Bot has read it, so it can still be taken back.
    var notRead: Bool { waiting || unsent }
}

/// A page a Bot's browser opened, as a link to it is shown: the title, the page's own line, the site, and a picture's name.
struct LinkPreview: Decodable, Hashable, Identifiable {
    let url: String
    let title: String
    let about: String
    let site: String
    let shot: String
    var id: String { url }
    enum CodingKeys: String, CodingKey { case url, title, about, site, shot }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        url = try c.decode(String.self, forKey: .url)
        title = c.text(.title); about = c.text(.about); site = c.text(.site); shot = c.text(.shot)
    }
}

/// One field of a draft a Bot prepared (an email or chat message): shown in the approval card, some of them editable.
struct DraftField: Decodable, Hashable, Identifiable {
    let key: String
    let label: String
    let value: String
    let long: Bool
    let editable: Bool
    var id: String { key }
}

struct CallLine: Decodable, Hashable {
    let who: String
    let text: String
}

struct ReplyQuote: Decodable, Hashable {
    let id: String
    let who: String
    let text: String
}

extension ChatItem: Decodable {
    enum CodingKeys: String, CodingKey {
        case id, ts, kind, data
        case botId = "bot_id", groupId = "group_id"
    }
    enum DataKeys: String, CodingKey {
        case text, origin, routineName, started, from, to, via, tool, summary, status, title, reason, warning, site, output, outputTruncated, files, pics, reaction, replyTo, voice
        case options, answer, name, prompt, scheduleText, why, path, size, note, seconds, lines, draft, edited, app, rule, connector, links, macOnly, waiting, unsent, soon, retry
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
        text = string(.text); origin = string(.origin); routineName = string(.routineName); started = string(.started); from = string(.from); to = string(.to)
        via = string(.via); tool = string(.tool); summary = string(.summary); status = string(.status); title = string(.title)
        reason = string(.reason); warning = string(.warning); site = string(.site); output = string(.output)
        outputTruncated = d.flag(.outputTruncated)
        files = (try? d.decode([String].self, forKey: .files)) ?? []
        pics = (try? d.decode([String].self, forKey: .pics)) ?? []
        links = (try? d.decode(LenientList<LinkPreview>.self, forKey: .links))?.values ?? []
        reaction = string(.reaction)
        voice = d.flag(.voice)
        replyTo = try? d.decode(ReplyQuote.self, forKey: .replyTo)
        options = (try? d.decode([String].self, forKey: .options)) ?? []
        answer = string(.answer); name = string(.name); prompt = string(.prompt); scheduleText = string(.scheduleText); why = string(.why); connector = string(.connector)
        path = string(.path); note = string(.note)
        size = try? d.decode(Double.self, forKey: .size)
        seconds = try? d.decode(Double.self, forKey: .seconds)
        lines = (try? d.decode(LenientList<CallLine>.self, forKey: .lines))?.values ?? []
        draft = (try? d.decode(LenientList<DraftField>.self, forKey: .draft))?.values ?? []
        app = string(.app)
        edited = d.flag(.edited)
        macOnly = d.flag(.macOnly)
        canAlways = d.contains(.rule)
        waiting = d.flag(.waiting); unsent = d.flag(.unsent); soon = d.flag(.soon); retry = d.flag(.retry)
    }
}

/// A model provider set up on the Mac. The phone can choose among them, not add one or see a key.
struct Provider: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let kind: String
    let hasKey: Bool
    enum CodingKeys: String, CodingKey { case id, name, kind, hasKey }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name); kind = c.text(.kind); hasKey = c.flag(.hasKey)
    }
}
struct Skill: Decodable, Identifiable, Hashable { let id: String; let name: String; let description: String; let body: String }
/// A connected app, as a phone sees it: that it exists and whether it is connected.
struct Connector: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let description: String
    let state: String
    let bots: [String]   // the Bots it is switched on for
    let readers: [String] // the Bots that may only read there; set on the Mac
    enum CodingKeys: String, CodingKey { case id, name, description, status, bots, readers }
    enum StatusKeys: String, CodingKey { case state }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name); description = c.text(.description)
        bots = (try? c.decode([String].self, forKey: .bots)) ?? []
        readers = (try? c.decode([String].self, forKey: .readers)) ?? []
        state = (try? c.nestedContainer(keyedBy: StatusKeys.self, forKey: .status))?.text(.state) ?? "idle"
    }
}
struct Schedule: Codable, Hashable {
    var type: String
    var time: String?
    var minutes: Int?
    /// The days a daily one keeps to ("sun" to "sat"); nil is every day.
    var days: [String]?
    /// The day of a one-time one, "2026-12-25".
    var date: String?

    static let week = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
    /// As the Mac takes it.
    var body: [String: Any] {
        var out: [String: Any] = ["type": type]
        if let time { out["time"] = time }
        if let minutes { out["minutes"] = minutes }
        if let days { out["days"] = days }
        if let date { out["date"] = date }
        return out
    }
    var words: String {
        switch type {
        case "daily":
            guard let days else { return "every day at \(time ?? "")" }
            return "every \(Self.week.filter(days.contains).map { $0.capitalized }.joined(separator: ", ")) at \(time ?? "")"
        case "once": return "once, on \(date ?? "") at \(time ?? "")"
        default: return "every \(minutes ?? 0) minutes"
        }
    }
}
/// A ready-made team: a few Bots that work together, made in one go with their own group chat.
struct Team: Decodable, Hashable, Identifiable {
    struct Member: Decodable, Hashable { let name: String; let color: String; let shape: String }
    let name: String
    let about: String
    let bots: [Member]
    var id: String { name }
}
struct Template: Decodable, Hashable, Identifiable {
    struct Suggested: Decodable, Hashable { let name: String; let prompt: String; let schedule: Schedule }
    let name: String
    let job: String
    let routine: Suggested?
    var id: String { name }
}
struct Routine: Decodable, Identifiable, Hashable {
    struct Run: Decodable, Hashable { let ts: Double; let status: String; let summary: String?; let cost: Double? }
    let id: String
    let name: String
    let prompt: String
    let kind: String
    let schedule: Schedule?
    let scheduleText: String
    let enabled: Bool
    let nextRun: Double?
    let hookUrl: String?
    let runs: [Run]
    /// "checkin" for the Primary Bot's daily check-in, which the app keeps; "" for the person's own routines.
    var builtin = ""
    /// For the check-in: what the person asked of it in their own words, which stand at the end of its instruction
    /// (after CHECKIN_WISHES in server/api.ts).
    var wishes: String { prompt.range(of: "which goes before the above where they differ:\n").map { String(prompt[$0.upperBound...]) } ?? "" }
    /// What starts it from outside: a webhook's source, an email's or a Slack message's filters.
    var trigger = Trigger()
    /// Whether its webhook address goes through the Mac's tunnel, so GitHub and Linear can reach it.
    var hookPublic = false
    /// Each run starts a new conversation instead of continuing the Bot's chat.
    var fresh = false
    /// A one-time routine whose time has passed.
    var finished = false
    struct Trigger: Decodable, Hashable {
        var source: String?; var from: String?; var subject: String?; var channel: String?; var contains: String?
        /// A routine that watches for something new: "page" with its address, or "app" (set up on the Mac), and how often it looks.
        var target: String?; var url: String?; var minutes: Int?
    }
    /// For a routine that watches a page or an app: when it last looked, and what went wrong if that failed.
    struct WatchStatus: Decodable, Hashable { var checked: Double?; var error: String?; var changed: Double? }
    var watch: WatchStatus?
    enum CodingKeys: String, CodingKey { case id, name, prompt, kind, schedule, scheduleText, enabled, hookUrl, runs, builtin, trigger, hookPublic, watch, fresh, finished; case nextRun = "next_run" }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.text(.name); prompt = c.text(.prompt); kind = c.text(.kind)
        schedule = try? c.decode(Schedule.self, forKey: .schedule)
        scheduleText = c.text(.scheduleText); enabled = c.flag(.enabled)
        nextRun = try? c.decode(Double.self, forKey: .nextRun)
        hookUrl = try? c.decode(String.self, forKey: .hookUrl)
        runs = (try? c.decode(LenientList<Run>.self, forKey: .runs))?.values ?? []
        builtin = c.text(.builtin)
        trigger = (try? c.decode(Trigger.self, forKey: .trigger)) ?? Trigger()
        hookPublic = c.flag(.hookPublic); fresh = c.flag(.fresh); finished = c.flag(.finished)
        watch = try? c.decode(WatchStatus.self, forKey: .watch)
    }
}
struct PageRef: Decodable, Identifiable, Hashable { let id: String; let title: String; let updated: Double }
struct Page: Decodable, Identifiable, Hashable {
    let id: String; let title: String; let content: String; let updated: Double
    /// Shared by link: readable by anyone with it, through the Mac's tunnel. `shareUrl` is "" while away access is off.
    var shared: Bool? = nil
    var shareUrl: String? = nil
}
/// What a Page held before: when that was written, by whom, and, once opened, the text itself.
struct PageVersion: Decodable, Identifiable, Hashable {
    let id: String
    let ts: Double
    let by: String
    let title: String
    let content: String
    enum CodingKeys: String, CodingKey { case id, ts, by, title, content }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        ts = c.number(.ts); by = c.text(.by); title = c.text(.title); content = c.text(.content)
    }
}
struct PageVersions: Decodable { let versions: LenientList<PageVersion> }
struct MemoryNote: Decodable, Identifiable, Hashable { let id: String; let text: String }
struct Rule: Decodable, Identifiable, Hashable {
    let id: String; let kind: String; let pattern: String
    private static let kinds = ["connector": "Use", "command": "Run", "site-read": "Read", "site-act": "Click and type on", "phone": "On your iPhone:", "image": "Create", "search": "Search"]

    /// What it covers, in words: "Run npm", "Read example.com".
    func words(_ connectors: [Connector]) -> String { "\(Self.kinds[kind] ?? kind) \(what(connectors))" }
    private func what(_ connectors: [Connector]) -> String {
        switch kind {
        case "phone":
            let parts = pattern.split(separator: ":").map(String.init), app = parts.first ?? ""
            let names = ["location": "where it is", "timer": "timers and alarms", "home": "Apple Home accessories", "health": "Apple Health data"]
            return "\(parts.last == "change" ? "change" : "read") \(names[app] ?? app)"
        case "image": return "pictures, without asking"
        case "search": return "the web, without asking"
        case "connector":
            // Stored as "<connector id>:<tool>"; the connector's name is what you know it by.
            guard let colon = pattern.firstIndex(of: ":") else { return pattern }
            return "\(connectors.first { pattern.hasPrefix($0.id + ":") }?.name ?? "?") · \(pattern[pattern.index(after: colon)...])"
        default: return pattern
        }
    }
}

/// What a Bot's own browser is doing: whether a page is open, its address, and whether there is a picture of it.
struct BrowserStatus: Decodable, Hashable {
    var open = false
    var url = ""
    var headed = false
    var hasShot = false
    enum CodingKeys: String, CodingKey { case open, url, headed, hasShot }
    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        open = c.flag(.open); url = c.text(.url); headed = c.flag(.headed); hasShot = c.flag(.hasShot)
    }
}
/// A file the phone sent to the Mac, waiting to go out with a message.
struct Uploaded: Decodable, Hashable, Identifiable {
    let path: String
    let name: String
    let image: Bool
    var id: String { path }
    enum CodingKeys: String, CodingKey { case path, name, image }
    /// A file that is in the workspace already, to go out with another message.
    init(path: String, name: String, image: Bool) { self.path = path; self.name = name; self.image = image }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path); name = c.text(.name); image = c.flag(.image)
    }
}
/// A folder of the Bots' workspace, or the start of one of its files.
struct FileListing: Decodable {
    struct Entry: Decodable, Hashable, Identifiable {
        let name: String
        let dir: Bool
        let size: Double
        var id: String { name }
        enum CodingKeys: String, CodingKey { case name, dir, size }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = try c.decode(String.self, forKey: .name); dir = c.flag(.dir); size = c.number(.size)
        }
    }
    let dir: Bool
    let entries: [Entry]
    let size: Double
    let binary: Bool
    let truncated: Bool
    let content: String
    let image: Bool
    enum CodingKeys: String, CodingKey { case dir, entries, size, binary, truncated, content, image }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        dir = c.flag(.dir); entries = (try? c.decode(LenientList<Entry>.self, forKey: .entries))?.values ?? []
        size = c.number(.size); binary = c.flag(.binary); truncated = c.flag(.truncated); content = c.text(.content); image = c.flag(.image)
    }
}

/// One of your Auto Review rules: plain words for what may run without asking, or must always ask.
struct ReviewRule: Codable, Hashable {
    var mode: String
    var text: String
}
/// The settings kept on the Mac that a phone may see and change. The Mac's own look is not among them.
struct MacSettings: Decodable, Equatable {
    var aboutYou = ""
    var dailyCap = 0.0          // dollars per day for unattended work, all Bots together; 0 = no cap
    var rolloverTokens = 0.0
    var reviewRules: [ReviewRule] = []
    /// The clock routines keep when a Bot has none of its own; "" follows the Mac's, which is `macTimezone`.
    var timezone = ""
    var macTimezone = ""
    enum CodingKeys: String, CodingKey { case aboutYou = "about_you", dailyCap = "daily_cap_usd", rolloverTokens = "rollover_tokens", reviewRules = "review_rules", timezone, macTimezone = "mac_timezone" }
    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        aboutYou = c.text(.aboutYou); dailyCap = c.number(.dailyCap); rolloverTokens = c.number(.rolloverTokens)
        reviewRules = (try? c.decode(LenientList<ReviewRule>.self, forKey: .reviewRules))?.values ?? []
        timezone = c.text(.timezone); macTimezone = c.text(.macTimezone)
    }
}
/// What the Bots' model calls cost: today in dollars, the daily cap for unattended work (dollars), and the
/// last seven days by Bot and by day. Tokens are kept for the detail.
struct UsageReport: Decodable {
    struct Row: Decodable {
        let botId: String
        let name: String
        let day: String
        let tokens: Double
        let calls: Double
        let cost: Double
        let unpriced: Double
        enum CodingKeys: String, CodingKey { case botId = "bot_id", name, day, input, output, cached, calls, cost, unpriced }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            botId = c.text(.botId); name = c.text(.name); day = c.text(.day)
            tokens = c.number(.input) + c.number(.output) + c.number(.cached); calls = c.number(.calls)
            cost = c.number(.cost); unpriced = c.number(.unpriced)
        }
    }
    let cap: Double
    let today: Double
    let todayTokens: Double
    let rows: [Row]
    enum CodingKeys: String, CodingKey { case cap, today, todayTokens, rows }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cap = c.number(.cap); today = c.number(.today); todayTokens = c.number(.todayTokens)
        rows = (try? c.decode(LenientList<Row>.self, forKey: .rows))?.values ?? []
    }
}

/// Dollars as the app shows them: cents below $100, whole dollars above, and a floor for tiny amounts.
func dollars(_ x: Double) -> String {
    if x == 0 { return "$0" }
    if x < 0.01 { return "<$0.01" }
    return x < 100 ? String(format: "$%.2f", x) : "$" + Int(x.rounded()).formatted()
}

struct StateResponse: Decodable {
    let bots: LenientList<Bot>
    let groups: LenientList<GroupChat>?
    let providers: LenientList<Provider>?
    let skills: LenientList<Skill>?
    let connectors: LenientList<Connector>?
    let templates: LenientList<Template>?
    let teams: LenientList<Team>?
    let claudeModels: [String]?
    let settings: MacSettings?
    /// Since when everything is stopped, in milliseconds; 0 when it is not, absent from an older Mac.
    let held: Double?
    /// The Mac's tunnel address, "" if it has none, absent from a Mac that does not know about tunnels.
    let remote: String?
}
struct BotResponse: Decodable {
    let bot: Bot
    let items: LenientList<ChatItem>
    /// True when the chat has older items than the ones sent.
    let more: Bool?
    let pages: LenientList<PageRef>?
    let memory: LenientList<MemoryNote>?
    let rules: LenientList<Rule>?
    let routines: LenientList<Routine>?
    let connectorIds: [String]?
    let browser: BrowserStatus?
}
/// Everything about one Bot besides its conversation: what Details shows.
struct BotExtras: Hashable {
    var pages: [PageRef] = []
    var memory: [MemoryNote] = []
    var rules: [Rule] = []
    var routines: [Routine] = []
    var connectorIds: [String] = []
    var browser = BrowserStatus()
}
struct GroupResponse: Decodable { let group: GroupChat; let items: LenientList<ChatItem> }
struct Created: Decodable { let id: String; let hookKey: String?; var hookUrl: String? = nil }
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
    /// For "phone_request": the request a Bot is waiting on (see PhoneApps.swift).
    let id: String?
    /// For "status" when a run ended: done, error, stopped or skipped.
    let outcome: String?

    enum CodingKeys: String, CodingKey { case type, botId, groupId, item, running, kind, text, id, outcome }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decode(String.self, forKey: .type)
        botId = try? c.decode(String.self, forKey: .botId)
        groupId = try? c.decode(String.self, forKey: .groupId)
        item = try? c.decode(ChatItem.self, forKey: .item)
        running = try? c.decode(Bool.self, forKey: .running)
        kind = try? c.decode(String.self, forKey: .kind)
        text = try? c.decode(String.self, forKey: .text)
        id = try? c.decode(String.self, forKey: .id)
        outcome = try? c.decode(String.self, forKey: .outcome)
    }
}

struct Connection: Codable, Equatable {
    var host: String
    var port: Int
    var fingerprint: String
    /// The Mac's tunnel address ("https://..."), for when this phone is not on the Mac's network. The Mac
    /// tells the phone this over the pinned connection at home; nil if the Mac has no tunnel.
    var remote: String?
}

/// The Mac's answer when this phone hands over, or takes back, its push address.
struct PushResponse: Decodable { let push: Bool }

/// Today: what waits for your OK, what ran without you in the last day, each Bot's latest reply, and the
/// Pages written this week, with today's spending. Read-only; cards are answered as in a chat.
struct TodayReport: Decodable {
    struct Run: Decodable, Identifiable {
        let ts: Double, status: String, summary: String, cost: Double?, routineId: String, name: String, botId: String
        var id: String { "\(routineId)-\(ts)" }
        enum CodingKeys: String, CodingKey { case ts, status, summary, cost, name, routineId = "routine_id", botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            ts = c.number(.ts); status = c.text(.status); summary = c.text(.summary); name = c.text(.name)
            routineId = c.text(.routineId); botId = c.text(.botId); cost = try? c.decodeIfPresent(Double.self, forKey: .cost)
        }
    }
    struct Reply: Decodable, Identifiable {
        let id: String, botId: String, ts: Double, unread: Bool, preview: String
        enum CodingKeys: String, CodingKey { case id, ts, unread, preview, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); botId = c.text(.botId); ts = c.number(.ts); preview = c.text(.preview)
            unread = (try? c.decode(Bool.self, forKey: .unread)) ?? false
        }
    }
    struct PageRow: Decodable, Identifiable {
        let id: String, botId: String, title: String, updated: Double
        enum CodingKeys: String, CodingKey { case id, title, updated, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); botId = c.text(.botId); title = c.text(.title); updated = c.number(.updated)
        }
    }
    /// A routine that runs soon, and its schedule in words.
    struct Next: Decodable, Identifiable {
        let id: String, name: String, botId: String, at: Double, when: String
        enum CodingKeys: String, CodingKey { case id, name, at, when, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); name = c.text(.name); botId = c.text(.botId); at = c.number(.at); when = c.text(.when)
        }
    }
    let waiting: [ChatItem]
    let runs: [Run]
    let next: [Next]
    let replies: [Reply]
    let pages: [PageRow]
    let spent: Double
    let cap: Double
    enum CodingKeys: String, CodingKey { case waiting, runs, next, replies, pages, spend }
    enum SpendKeys: String, CodingKey { case today, cap }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        waiting = (try? c.decode(LenientList<ChatItem>.self, forKey: .waiting))?.values ?? []
        runs = (try? c.decode(LenientList<Run>.self, forKey: .runs))?.values ?? []
        next = (try? c.decode(LenientList<Next>.self, forKey: .next))?.values ?? []   // not sent by an older Mac
        replies = (try? c.decode(LenientList<Reply>.self, forKey: .replies))?.values ?? []
        pages = (try? c.decode(LenientList<PageRow>.self, forKey: .pages))?.values ?? []
        let s = try? c.nestedContainer(keyedBy: SpendKeys.self, forKey: .spend)
        spent = s?.number(.today) ?? 0; cap = s?.number(.cap) ?? 0
    }
}

/// What a search found in the chats and Pages, newest first, each with the words around the match.
struct SearchReport: Decodable {
    struct Message: Decodable, Identifiable {
        let id: String, botId: String, groupId: String, ts: Double, kind: String, snippet: String
        enum CodingKeys: String, CodingKey { case id, ts, kind, snippet, botId = "bot_id", groupId = "group_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); botId = c.text(.botId); groupId = c.text(.groupId); ts = c.number(.ts); kind = c.text(.kind); snippet = c.text(.snippet)
        }
    }
    struct PageHit: Decodable, Identifiable {
        let id: String, botId: String, title: String, updated: Double, snippet: String
        enum CodingKeys: String, CodingKey { case id, title, updated, snippet, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); botId = c.text(.botId); title = c.text(.title); updated = c.number(.updated); snippet = c.text(.snippet)
        }
    }
    struct RoutineHit: Decodable, Identifiable {
        let id: String, botId: String, name: String, snippet: String
        enum CodingKeys: String, CodingKey { case id, name, snippet, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); botId = c.text(.botId); name = c.text(.name); snippet = c.text(.snippet)
        }
    }
    struct FileHit: Decodable, Identifiable {
        let id: String, botId: String, ts: Double, path: String
        enum CodingKeys: String, CodingKey { case id, ts, path, botId = "bot_id" }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.text(.id); botId = c.text(.botId); ts = c.number(.ts); path = c.text(.path)
        }
    }
    let q: String
    let messages: [Message]
    let pages: [PageHit]
    let routines: [RoutineHit]
    let files: [FileHit]
    enum CodingKeys: String, CodingKey { case q, messages, pages, routines, files }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        q = c.text(.q)
        messages = (try? c.decode(LenientList<Message>.self, forKey: .messages))?.values ?? []
        pages = (try? c.decode(LenientList<PageHit>.self, forKey: .pages))?.values ?? []
        routines = (try? c.decode(LenientList<RoutineHit>.self, forKey: .routines))?.values ?? []
        files = (try? c.decode(LenientList<FileHit>.self, forKey: .files))?.values ?? []
    }
}

/// One thing in a Bot's Library: a Page, a picture, a file or a link it made, newest first.
struct LibraryEntry: Decodable, Identifiable, Hashable {
    let key: String
    let kind: String
    let title: String
    let ts: Double
    var pinned: Bool
    let pageId: String?
    let shared: Bool
    let path: String?
    let url: String?
    let size: Double?
    var id: String { key }
    enum CodingKeys: String, CodingKey { case key, kind, title, ts, pinned, pageId, shared, path, url, size }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        kind = c.text(.kind); title = c.text(.title); ts = c.number(.ts); pinned = c.flag(.pinned); shared = c.flag(.shared)
        pageId = try? c.decode(String.self, forKey: .pageId)
        path = try? c.decode(String.self, forKey: .path)
        url = try? c.decode(String.self, forKey: .url)
        size = try? c.decode(Double.self, forKey: .size)
    }
}
struct LibraryResponse: Decodable { let entries: LenientList<LibraryEntry> }
