import ActivityKit
import AVFAudio
import Combine
import SwiftUI

/// The one voice chat that can be on at a time. It belongs to the app, not to a chat's screen, so the call goes
/// on when you open another chat or leave the app (as in Grok Bot): the Lock Screen and the Dynamic Island then
/// show it, with buttons to mute and to hang up. A phone call that takes the microphone ends it, like Hang up.
@MainActor
final class CallCenter: ObservableObject {
    static let shared = CallCenter()
    let voice = VoiceSession()
    /// The Bot on the line, if any.
    @Published private(set) var botId: String?
    /// When the Bot answered (the call left "Calling…").
    @Published private(set) var answered: Date?
    private var started = Date()
    private weak var model: AppModel?
    private var watching: Set<AnyCancellable> = []
    private var pulse = ""
    private var activity: Activity<CallActivityAttributes>?
    /// iOS lets an app go on outside the screen only while it really plays or records. Between turns a voice chat
    /// does neither (the Bot is thinking, or the microphone is muted), so a silent loop plays for the whole call.
    private var keeper: AVAudioPlayer?

    func isOn(_ id: String) -> Bool { botId == id }

    func start(_ id: String, model: AppModel) {
        guard botId == nil else { return }
        self.model = model
        if voice.muted { voice.muted = false }   // a new call never starts muted because the last one ended so
        voice.send = { [weak model] text in await model?.send(text, to: id, spoken: true) ?? false }
        voice.currentItems = { [weak model] in model?.items[id] ?? [] }
        voice.speech = { [weak model] text in await model?.speech(text) }
        voice.warm = { [weak model] in await model?.warmSpeech(listen: true) }
        voice.transcribe = { [weak model] wav, hint in await model?.transcribe(wav, hint: hint) }
        botId = id
        started = Date()
        answered = nil
        pulse = ""
        watch(model)
        showActivity(model)
        keepAlive()
        Task { await voice.start() }
    }

    private func keepAlive() {
        let session = AVAudioSession.sharedInstance()
        // The same setting the voice chat itself listens with, so nothing changes under it later.
        try? session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers, .allowBluetoothHFP])
        try? session.setActive(true, options: .notifyOthersOnDeactivation)
        guard let player = try? AVAudioPlayer(data: Self.silence) else { return }
        player.numberOfLoops = -1
        player.volume = 0
        player.play()
        keeper = player
    }
    private func letGo() { keeper?.stop(); keeper = nil }

    /// Half a second of silence as a WAV file (8 kHz, 16 bit, one channel).
    private static let silence: Data = {
        let rate: UInt32 = 8000, size: UInt32 = 8000
        var data = Data()
        func number<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
        data.append(contentsOf: Array("RIFF".utf8)); number(36 + size); data.append(contentsOf: Array("WAVEfmt ".utf8))
        number(UInt32(16)); number(UInt16(1)); number(UInt16(1)); number(rate); number(rate * 2); number(UInt16(2)); number(UInt16(16))
        data.append(contentsOf: Array("data".utf8)); number(size); data.append(Data(count: Int(size)))
        return data
    }()

    /// Ends the call. It becomes a card in the chat: how long it was and what was said.
    func hangUp() {
        guard let id = botId else { return }
        letGo()   // first: the audio session cannot be closed while something still plays
        voice.stop()
        botId = nil
        answered = nil
        watching.removeAll()
        endActivity()
        let began = started
        Task { await model?.endCall(id, started: began) }
    }

    func toggleMute() {
        guard botId != nil else { return }
        voice.muted.toggle()
    }

    // The buttons on the Lock Screen and the Dynamic Island. iOS wakes the app for them and may put it back to
    // sleep as soon as they return, so each waits until the Live Activity shows what it did.
    func muteFromActivity() async {
        guard botId != nil else { await endLeftovers(); return }
        voice.muted.toggle()
        await pushState()
    }
    func hangUpFromActivity() async {
        guard let id = botId else { await endLeftovers(); return }
        letGo()   // first: the audio session cannot be closed while something still plays
        voice.stop()
        botId = nil
        answered = nil
        watching.removeAll()
        let began = started, live = activity
        activity = nil; shown = nil
        await live?.end(nil, dismissalPolicy: .immediate)
        await model?.endCall(id, started: began)
    }
    private func endLeftovers() async {
        for old in Activity<CallActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
    }

    // MARK: What the call follows

    private func watch(_ model: AppModel) {
        watching.removeAll()
        // Whatever changes in the chat or in the call: the voice reads on, and the Lock Screen follows.
        model.objectWillChange.merge(with: voice.objectWillChange).receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.follow() }.store(in: &watching)
        // A phone call, FaceTime or another app taking the microphone ends the voice chat, the same as Hang up.
        NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: RunLoop.main)
            .sink { [weak self] note in
                guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
                self?.hangUp()
            }.store(in: &watching)
    }

    private func follow() {
        guard let id = botId, let model else { return }
        if let problem = voice.problem {
            voice.problem = nil
            model.error = problem
            hangUp()
            return
        }
        if answered == nil, voice.phase != .preparing { answered = Date() }
        let items = model.items[id] ?? []
        let running = model.bots.first { $0.id == id }?.running == true
        let waiting = items.contains { ($0.kind == "approval" || $0.kind == "secure_form") && $0.status == "pending" }
        let writing = model.streaming[id] ?? ""
        let now = "\(voice.phase)-\(running)-\(items.count)-\(items.last?.id ?? "")-\(waiting)-\(writing.utf16.count)"
        if now != pulse {
            pulse = now
            voice.advance(running: running, items: items, writing: writing, waitingOnCard: waiting)
        }
        updateActivity()
    }

    // MARK: The Lock Screen and the Dynamic Island

    private var state: CallActivityAttributes.ContentState {
        .init(phase: answered == nil ? "calling" : "on", muted: voice.muted, since: (answered ?? Date()).timeIntervalSince1970)
    }
    private var shown: CallActivityAttributes.ContentState?

    private func showActivity(_ model: AppModel) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled, let id = botId, let bot = model.bots.first(where: { $0.id == id }) else { return }
        let attributes = CallActivityAttributes(botId: id, botName: bot.name.trimmingCharacters(in: .whitespaces), color: bot.color)
        shown = state
        do { activity = try Activity.request(attributes: attributes, content: .init(state: state, staleDate: nil), pushType: nil) }
        catch { NSLog("KodeBots call activity: %@", String(describing: error)) }
    }

    private func updateActivity() {
        guard activity != nil, botId != nil else { return }
        let next = state
        guard next.phase != shown?.phase || next.muted != shown?.muted else { return }
        Task { await pushState() }
    }
    private func pushState() async {
        guard let activity, botId != nil else { return }
        let next = state
        guard next.phase != shown?.phase || next.muted != shown?.muted else { return }
        shown = next
        await activity.update(.init(state: next, staleDate: nil))
    }

    private func endActivity() {
        guard let activity else { return }
        self.activity = nil
        shown = nil
        let last = CallActivityAttributes.ContentState(phase: "ended", muted: false, since: Date().timeIntervalSince1970)
        Task { await activity.end(.init(state: last, staleDate: nil), dismissalPolicy: .immediate) }
    }

    /// A call that was on when the app was closed has left its Live Activity behind: nothing is on the line now.
    func clearLeftovers() {
        guard botId == nil else { return }
        Task { await endLeftovers() }
    }
}

/// While you are on the line and looking at something else: who the call is with and how long it has run. A tap
/// goes back to that chat; the red button hangs up. (In the Bot's own chat the voice bar says all this.)
struct CallBanner: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var call = CallCenter.shared
    /// The chat this banner sits in, if any: it is not shown in the call's own chat.
    var inChat: String? = nil

    var body: some View {
        if let id = call.botId, id != inChat, let bot = model.bots.first(where: { $0.id == id }) {
            HStack(spacing: 10) {
                Button { Push.shared.open = .chat(id) } label: {
                    HStack(spacing: 10) {
                        BotAvatar(bot: bot, size: 28)
                        VStack(alignment: .leading, spacing: 0) {
                            Text("Voice chat").font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.text)
                            Group {
                                if let answered = call.answered { Text("\(bot.name.trimmingCharacters(in: .whitespaces)) · \(Text(answered, style: .timer))") }
                                else { Text("Calling \(bot.name.trimmingCharacters(in: .whitespaces))…") }
                            }
                            .font(.tiny).monospacedDigit().foregroundStyle(Theme.muted).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Voice chat with \(bot.name). Opens its chat.")
                Button { call.toggleMute() } label: {
                    Image(systemName: call.voice.muted ? "mic.slash.fill" : "mic.fill").font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.text)
                        .frame(width: 34, height: 34).background(Theme.raised, in: Circle())
                }
                .accessibilityLabel(call.voice.muted ? "Unmute" : "Mute")
                Button { call.hangUp() } label: {
                    Image(systemName: "xmark").font(.system(size: 13, weight: .bold)).foregroundStyle(.white)
                        .frame(width: 34, height: 34).background(Theme.danger, in: Circle())
                }
                .accessibilityLabel("Hang up")
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Theme.float).floatShadow())
            .padding(.horizontal, 14).padding(.bottom, 6)
        }
    }
}
