import ActivityKit
import Foundation

/// Dictation started from Siri, Spotlight or a shortcut, without the app on screen (as in Grok Bot): the phone
/// listens, the Lock Screen and the Dynamic Island show what it has heard, and their buttons send it or cancel.
/// Nothing is sent until Send is pressed. What was heard is also kept on the phone until then, so Send still
/// works if iOS put the app to sleep in between.
@MainActor
final class SiriDictation {
    static let shared = SiriDictation()
    private let dictation = Dictation()
    private var activity: Activity<DictationActivityAttributes>?
    private var bot: (id: String, name: String)?
    private var heard = ""
    private var giveUp: Task<Void, Never>?
    private static let kept = "dictation-waiting"

    var busy: Bool { bot != nil }

    /// Starts listening. False when it could not (no microphone, not allowed, Live Activities off): the caller
    /// then asks the old way, with Siri's own question.
    func start(botId: String, name: String, color: String) async -> Bool {
        guard !busy, CallCenter.shared.botId == nil, ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
        await clearLeftovers()
        heard = ""
        var scripted: String?
        #if DEBUG
        // For checking this where there is no microphone: with the "dictateSay" default set, that text is "heard".
        scripted = UserDefaults.standard.string(forKey: "dictateSay")
        #endif
        if scripted == nil {
            dictation.problem = nil
            dictation.heard = { [weak self] text in self?.hear(text) }
            dictation.ended = { [weak self] in self?.stoppedListening() }
            await dictation.start()
            guard dictation.on else { return false }
        }
        bot = (botId, name)
        keep()
        if let scripted {
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(2)); self?.hear(scripted)
                try? await Task.sleep(for: .seconds(6)); self?.stoppedListening()
            }
        }
        let attributes = DictationActivityAttributes(botId: botId, botName: name, color: color)
        do {
            activity = try Activity.request(attributes: attributes, content: .init(state: .init(phase: "listening", heard: ""), staleDate: Date().addingTimeInterval(180)), pushType: nil)
        } catch {
            NSLog("KodeBots dictation activity: %@", String(describing: error))
            dictation.stop(); bot = nil; forget()
            return false
        }
        // Never left open: three minutes without Send or Cancel and it is dropped, unsent.
        giveUp = Task { [weak self] in
            try? await Task.sleep(for: .seconds(170))
            if !Task.isCancelled { await self?.cancel() }
        }
        return true
    }

    private func hear(_ text: String) {
        heard = text
        keep()
        show("listening")
    }

    /// The phone stopped listening by itself (a long pause): what it heard waits for Send or Cancel.
    private func stoppedListening() {
        guard bot != nil else { return }
        show("ready")
    }

    func send() async {
        dictation.stop()
        giveUp?.cancel(); giveUp = nil
        // After iOS restarted the app for the button, what was heard is read back from where it was kept.
        let waiting = bot.map { (id: $0.id, name: $0.name, text: heard) } ?? Self.waiting()
        guard let waiting else { await finish("cancelled", ""); return }
        let text = waiting.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { await finish("problem", "Nothing was heard, so nothing was sent."); return }
        show("sending", text)
        do {
            let client = try pairedClient()
            defer { client.invalidate() }
            _ = try await client.send("POST", "/m/api/bots/\(waiting.id)/messages", body: ["text": text, "files": [String]()])
            await finish("sent", text)
        } catch {
            // Not lost: the words go to that chat's message field, for the next time the app is open.
            Prefill.put(text, into: waiting.id)
            await finish("problem", "Your Mac could not be reached. The words are in the chat's message field.")
        }
    }

    func cancel() async {
        dictation.stop()
        giveUp?.cancel(); giveUp = nil
        await finish("cancelled", "")
    }

    private func show(_ phase: String, _ text: String? = nil) {
        guard let activity else { return }
        let state = DictationActivityAttributes.ContentState(phase: phase, heard: String((text ?? heard).suffix(300)))
        Task { await activity.update(.init(state: state, staleDate: Date().addingTimeInterval(180))) }
    }

    private func finish(_ phase: String, _ text: String) async {
        bot = nil; heard = ""
        forget()
        let state = DictationActivityAttributes.ContentState(phase: phase, heard: String(text.suffix(300)))
        let all = Activity<DictationActivityAttributes>.activities
        activity = nil
        for one in all {
            await one.end(.init(state: state, staleDate: nil), dismissalPolicy: phase == "cancelled" ? .immediate : .after(Date().addingTimeInterval(8)))
        }
    }

    private func clearLeftovers() async {
        for old in Activity<DictationActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
    }

    // What was heard, kept on this phone until it is sent or cancelled.
    private func keep() {
        guard let bot else { return }
        UserDefaults.standard.set(["id": bot.id, "name": bot.name, "text": heard, "at": String(Date().timeIntervalSince1970)], forKey: Self.kept)
    }
    private func forget() { UserDefaults.standard.removeObject(forKey: Self.kept) }
    private static func waiting() -> (id: String, name: String, text: String)? {
        guard let d = UserDefaults.standard.dictionary(forKey: kept) as? [String: String], let id = d["id"], let text = d["text"],
              let at = Double(d["at"] ?? ""), Date().timeIntervalSince1970 - at < 600 else { return nil }
        return (id, d["name"] ?? "the Bot", text)
    }
}
