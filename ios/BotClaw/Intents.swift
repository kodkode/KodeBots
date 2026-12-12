import AppIntents
import SwiftUI

/// Your Bots' names, kept on this phone so Siri and Shortcuts can offer them without opening the app.
/// Only the name and which one is primary: nothing a Bot said or knows.
enum BotShelf {
    private static let key = "botShelf"
    struct Entry: Codable { let id: String; let name: String; let primary: Bool; var color: String? = nil }
    static var all: [Entry] {
        guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }
    static var primary: Entry? { all.first(where: \.primary) ?? all.first }
    /// Returns true when the list changed, so Siri can be told the new names.
    @discardableResult static func save(_ bots: [Bot]) -> Bool {
        let now = bots.filter { !$0.hidden }.map { Entry(id: $0.id, name: $0.name, primary: $0.primary, color: $0.color) }
        guard let data = try? JSONEncoder().encode(now), data != UserDefaults.standard.data(forKey: key) else { return false }
        UserDefaults.standard.set(data, forKey: key)
        refreshShareKit()
        return true
    }
    static func clear() { UserDefaults.standard.removeObject(forKey: key); ShareKit.clear() }
    /// Leaves the share extension what it needs: a copy of the pairing and these names. Without a pairing, nothing.
    static func refreshShareKit() {
        guard let data = UserDefaults.standard.data(forKey: "connection"), let saved = try? JSONDecoder().decode(Connection.self, from: data),
              let token = TokenStore.load() else { return ShareKit.clear() }
        ShareKit.save(.init(connection: saved, token: token, bots: all.map { .init(id: $0.id, name: $0.name, primary: $0.primary) }))
    }
}

/// What a link, Siri or a shortcut asked the app to do once it is open: start talking or dictating to a Bot.
@MainActor
final class Launch: ObservableObject {
    static let shared = Launch()
    enum Action: Equatable { case voice(String), dictate(String) }
    @Published var action: Action?
    func botId(of action: Action) -> String { switch action { case .voice(let id), .dictate(let id): id } }
}

/// Links into the app, the same as on the Mac:
///   kodebots://app/v1/prompt?id=<bot>&text=<words>   opens that Bot's chat with the words in the message field
///   kodebots://app/v1/chat?id=<bot>                  opens that Bot's chat
/// With no id it is the primary Bot. The words are only ever put in the field, never sent, and never replace
/// something you were already writing: a link from anywhere can open this.
enum Links {
    @MainActor static func open(_ url: URL) {
        guard url.scheme == "kodebots", url.host == "app" else { return }
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count == 2, parts[0] == "v1" else { return }
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String { query.first { $0.name == name }?.value ?? "" }
        let known = BotShelf.all
        guard let bot = value("id").isEmpty ? BotShelf.primary : known.first(where: { $0.id == value("id") }) else { return }
        switch parts[1] {
        case "prompt":
            Prefill.put(String(value("text").prefix(1000)), into: bot.id)
            Push.shared.open = .chat(bot.id)
        case "chat":
            Push.shared.open = .chat(bot.id)
        default: break
        }
    }
}

struct BotEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Bot"
    static let defaultQuery = BotQuery()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct BotQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [BotEntity] {
        BotShelf.all.filter { identifiers.contains($0.id) }.map { BotEntity(id: $0.id, name: $0.name) }
    }
    func entities(matching string: String) async throws -> [BotEntity] {
        BotShelf.all.filter { $0.name.localizedCaseInsensitiveContains(string) }.map { BotEntity(id: $0.id, name: $0.name) }
    }
    func suggestedEntities() async throws -> [BotEntity] { BotShelf.all.map { BotEntity(id: $0.id, name: $0.name) } }
}

enum IntentProblem: Error, CustomLocalizedStringResourceConvertible {
    case notPaired, noBot, unreachable(String)
    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .notPaired: "KodeBots is not paired with your Mac yet. Open KodeBots to pair."
        case .noBot: "You have no Bots yet."
        case .unreachable(let why): "Your Mac could not be reached. \(why)"
        }
    }
}

/// The paired Mac, reached from an intent that runs without the app on screen.
func pairedClient() throws -> Client {
    guard let data = UserDefaults.standard.data(forKey: "connection"), let saved = try? JSONDecoder().decode(Connection.self, from: data),
          let token = TokenStore.load() else { throw IntentProblem.notPaired }
    return Client(connection: saved, token: token)
}

struct ListBotsIntent: AppIntent {
    static let title: LocalizedStringResource = "List Bots"
    static let description = IntentDescription("Gives the names of your Bots.")

    func perform() async throws -> some IntentResult & ReturnsValue<[String]> & ProvidesDialog {
        let names = BotShelf.all.map(\.name)
        guard !names.isEmpty else { throw IntentProblem.noBot }
        return .result(value: names, dialog: "Your Bots: \(names.formatted(.list(type: .and))).")
    }
}

struct SendMessageIntent: AppIntent {
    static let title: LocalizedStringResource = "Send Message to a Bot"
    static let description = IntentDescription("Sends a message to one of your Bots. The Bot works on your Mac and answers in its chat.")

    @Parameter(title: "Bot") var bot: BotEntity
    @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true)) var message: String

    static var parameterSummary: some ParameterSummary { Summary("Send \(\.$message) to \(\.$bot)") }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .result(dialog: "There was nothing to send.") }
        let client = try pairedClient()
        defer { client.invalidate() }
        do { _ = try await client.send("POST", "/m/api/bots/\(bot.id)/messages", body: ["text": text, "files": [String]()]) }
        catch { throw IntentProblem.unreachable(error.localizedDescription) }
        return .result(dialog: "Sent to \(bot.name).")
    }
}

struct StartVoiceChatIntent: AppIntent {
    static let title: LocalizedStringResource = "Start Voice Chat"
    static let description = IntentDescription("Opens KodeBots and starts a voice chat with a Bot. With no Bot chosen, it is your primary Bot.")
    static let openAppWhenRun = true

    @Parameter(title: "Bot") var bot: BotEntity?

    @MainActor func perform() async throws -> some IntentResult {
        // Run again while on the line (the Action Button pressed a second time): it hangs up.
        if CallCenter.shared.botId != nil { CallCenter.shared.hangUp(); return .result() }
        guard !BotShelf.all.isEmpty else { throw IntentProblem.noBot }
        // No Bot picked for the shortcut: the primary Bot, and without one, ask which (as Grok Bot does).
        var id = bot?.id ?? BotShelf.all.first(where: \.primary)?.id
        if id == nil { id = try await $bot.requestValue("Which Bot?").id }
        guard let id else { throw IntentProblem.noBot }
        Launch.shared.action = .voice(id)
        return .result()
    }
}

/// Dictate a message to a Bot without opening the app: Siri asks what to say and writes it down, shows it for you
/// to send or cancel, and sends it. Run from the Shortcuts app or Spotlight, the same question takes typed or
/// dictated words.
///
/// With no message given, the phone itself listens (as in Grok Bot): a Live Activity on the Lock Screen and in the
/// Dynamic Island shows what it hears, with buttons to cancel or send. Where that cannot start, Siri asks instead.
struct StartDictationIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "Start Dictation"
    static let description = IntentDescription("Dictate a message to a Bot without opening KodeBots: say it, check it, and send. With no Bot chosen, it is your primary Bot.")
    static let openAppWhenRun = false

    @Parameter(title: "Bot") var bot: BotEntity?
    @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true)) var message: String?

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let to = bot.map({ (id: $0.id, name: $0.name) }) ?? BotShelf.primary.map({ (id: $0.id, name: $0.name) }) else { throw IntentProblem.noBot }
        let name = to.name.trimmingCharacters(in: .whitespaces)
        var said = message ?? ""
        if said.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // Run again while it is listening: nothing new starts, and Siri does not ask over it.
            if await SiriDictation.shared.busy { return .result(dialog: "Already listening.") }
            let color = BotShelf.all.first { $0.id == to.id }?.color ?? ""
            if await SiriDictation.shared.start(botId: to.id, name: name, color: color) {
                return .result(dialog: "Listening.")
            }
            said = try await $message.requestValue("What do you want to tell \(name)?") ?? ""
        }
        let text = said.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .result(dialog: "There was nothing to send.") }
        // Speech recognition can mishear: you see the words and choose to send or cancel.
        try await requestConfirmation(result: .result(dialog: "Send “\(text)” to \(name)?"), confirmationActionName: .send)
        let client = try pairedClient()
        defer { client.invalidate() }
        do { _ = try await client.send("POST", "/m/api/bots/\(to.id)/messages", body: ["text": text, "files": [String]()]) }
        catch { throw IntentProblem.unreachable(error.localizedDescription) }
        return .result(dialog: "Sent to \(name).")
    }
}

struct KodeBotsShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: StartVoiceChatIntent(),
                    phrases: ["Start a voice chat in \(.applicationName)", "Talk to \(\.$bot) in \(.applicationName)", "Talk to my Bot in \(.applicationName)"],
                    shortTitle: "Start Voice Chat", systemImageName: "waveform")
        AppShortcut(intent: StartDictationIntent(),
                    phrases: ["Start dictation in \(.applicationName)", "Dictate to \(\.$bot) in \(.applicationName)"],
                    shortTitle: "Start Dictation", systemImageName: "mic")
        AppShortcut(intent: SendMessageIntent(),
                    phrases: ["Send a message in \(.applicationName)", "Message \(\.$bot) in \(.applicationName)"],
                    shortTitle: "Send Message", systemImageName: "paperplane")
        AppShortcut(intent: ListBotsIntent(),
                    phrases: ["List my Bots in \(.applicationName)", "Which Bots do I have in \(.applicationName)"],
                    shortTitle: "List Bots", systemImageName: "person.2")
    }
}
