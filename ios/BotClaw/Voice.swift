import SwiftUI
import Speech
import AVFoundation

/// Voice chat: a spoken back-and-forth with one Bot, as on the Mac. The phone turns what you say into text and
/// sends it as an ordinary message, so everything stays in the conversation; the Bot's answer is read aloud and
/// then the phone listens again. Speech never answers an approval card or a sign-in form: the phone says it is
/// waiting, and the card is answered on screen.
@MainActor
final class VoiceSession: NSObject, ObservableObject {
    enum Phase { case listening, thinking, speaking, waitingOK }
    @Published private(set) var phase = Phase.listening
    @Published private(set) var heard = ""
    /// False when this phone cannot turn speech into text by itself and sends the audio to Apple to do it.
    @Published private(set) var onDevice = true
    @Published var muted = false { didSet { if muted { stopListening() } else { listen() } } }
    /// Set when voice chat cannot go on, in words for the user. The chat shows it and closes the bar.
    @Published var problem: String?

    /// Sends what was heard as a message; false if it did not go out.
    var send: (String) async -> Bool = { _ in false }
    /// The newest item in the chat, so the answer can be told apart from what was there before.
    var newestItem: () -> String? = { nil }

    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private let synth = AVSpeechSynthesizer()
    private var afterSpeech: [ObjectIdentifier: () -> Void] = [:]
    private var pause: Task<Void, Never>?
    private var partial = ""
    private var lastSeen: String?
    private var sentFromEmpty = false
    private var alive = false
    private var scripted = false

    func start() async {
        alive = true
        phase = .listening
        heard = ""
        synth.delegate = self
        onDevice = recognizer?.supportsOnDeviceRecognition ?? false
        #if DEBUG
        // For checking the loop where there is no microphone: "-voiceSay <text>" acts as if that was heard.
        if let line = UserDefaults.standard.string(forKey: "voiceSay") {
            scripted = true
            try? await Task.sleep(for: .seconds(1.5))
            if alive, phase == .listening { await said(line) }
            return
        }
        #endif
        guard let recognizer, recognizer.isAvailable else {
            problem = "Voice chat needs speech recognition, which is not available on this phone right now."
            return
        }
        let allowed = await withCheckedContinuation { answer in SFSpeechRecognizer.requestAuthorization { answer.resume(returning: $0 == .authorized) } }
        guard allowed else {
            problem = "Speech recognition is not allowed for KodeBots. You can allow it in the Settings app, under KodeBots."
            return
        }
        guard await AVAudioApplication.requestRecordPermission() else {
            problem = "Microphone access was not allowed, so voice chat cannot hear you. You can allow it in the Settings app, under KodeBots."
            return
        }
        onDevice = recognizer.supportsOnDeviceRecognition
        listen()
    }

    func stop() {
        alive = false
        stopListening()
        afterSpeech = [:]
        synth.stopSpeaking(at: .immediate)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Called whenever the chat changes. Once the Bot has finished, its answer is read aloud and the phone listens again.
    func advance(running: Bool, items: [ChatItem], waitingOnCard: Bool) {
        guard alive else { return }
        if phase == .thinking, waitingOnCard {
            phase = .waitingOK
            say("I need your OK on screen to continue.") {}
            return
        }
        if phase == .waitingOK, !waitingOnCard { phase = .thinking }
        guard phase == .thinking, !running else { return }
        // Only what came after the message that was spoken counts as its answer.
        let from: Int
        if sentFromEmpty { from = 0 } else if let at = items.firstIndex(where: { $0.id == lastSeen }) { from = at + 1 } else { return }
        guard let reply = items[from...].last(where: { $0.kind == "assistant" || $0.kind == "error" }) else { return }
        phase = .speaking
        say(Self.plain(reply.text ?? "")) { [weak self] in
            guard let self, self.alive else { return }
            self.phase = .listening
            self.listen()
        }
    }

    private func listen() {
        guard alive, !muted, !scripted, phase == .listening, task == nil, let recognizer else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers, .allowBluetoothHFP])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            // Keep the audio on the phone wherever the phone can do the work itself.
            if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
            self.request = request
            partial = ""
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            // With no usable microphone the format is empty, and listening to it would stop the app, not raise an error.
            guard format.sampleRate > 0, format.channelCount > 0 else {
                self.request = nil
                problem = "No microphone is available, so voice chat cannot hear you."
                return
            }
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            engine.prepare()
            try engine.start()
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                let ended = (result?.isFinal ?? false) || error != nil
                Task { @MainActor in self?.recognised(text, ended: ended) }
            }
        } catch {
            stopListening()
            problem = "The microphone could not be started, so voice chat cannot hear you."
        }
    }

    private func recognised(_ text: String?, ended: Bool) {
        guard alive, phase == .listening, task != nil else { return }
        if let text, !text.isEmpty {
            partial = text
            heard = text
            // A pause of a second and a half ends what you are saying.
            pause?.cancel()
            pause = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                if !Task.isCancelled { await self?.finish() }
            }
        }
        guard ended else { return }
        if partial.isEmpty {
            // Nothing was said in this stretch: listen again.
            stopListening()
            Task { [weak self] in try? await Task.sleep(for: .milliseconds(300)); self?.listen() }
        } else {
            Task { await finish() }
        }
    }

    private func finish() async {
        let text = partial.trimmingCharacters(in: .whitespacesAndNewlines)
        stopListening()
        guard alive, phase == .listening, !text.isEmpty else { return }
        await said(text)
    }

    private func said(_ text: String) async {
        heard = text
        lastSeen = newestItem()
        sentFromEmpty = lastSeen == nil
        phase = .thinking
        if !(await send(text)), alive { phase = .listening; listen() }
    }

    private func stopListening() {
        pause?.cancel(); pause = nil
        partial = ""
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio(); request = nil
        task?.cancel(); task = nil
    }

    private func say(_ text: String, then: @escaping () -> Void) {
        stopListening()
        let line = String(text.prefix(1500))
        guard !line.isEmpty else { then(); return }
        let utterance = AVSpeechUtterance(string: line)
        utterance.voice = AVSpeechSynthesisVoice(language: Locale.preferredLanguages.first)
        afterSpeech = [ObjectIdentifier(utterance): then]
        synth.stopSpeaking(at: .immediate)
        synth.speak(utterance)
        // If the phone never reports that it finished speaking, carry on anyway rather than sit silent.
        let id = ObjectIdentifier(utterance)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Double(min(150, 6 + line.count / 8))))
            self?.spoke(id)
        }
    }

    private func spoke(_ id: ObjectIdentifier) {
        guard let then = afterSpeech.removeValue(forKey: id) else { return }
        then()
    }

    /// A reply as it should be spoken: no code, no markdown signs, link text without its address.
    static func plain(_ markdown: String) -> String {
        var s = markdown.replacingOccurrences(of: "```[\\s\\S]*?```", with: " (code omitted) ", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\[([^\\]]+)\\]\\([^)]+\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "[*_`#>|]", with: "", options: .regularExpression)
        return s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }
}

extension VoiceSession: AVSpeechSynthesizerDelegate {
    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        let id = ObjectIdentifier(utterance)
        Task { @MainActor in self.spoke(id) }
    }
}

/// What shows in place of the message field while voice chat is on.
struct VoiceBar: View {
    @ObservedObject var voice: VoiceSession
    let bot: Bot
    let hangUp: () -> Void

    private var label: String {
        switch voice.phase {
        case .listening: return voice.muted ? "Muted" : "Listening"
        case .thinking: return "\(bot.name) is working"
        case .speaking: return "Speaking"
        case .waitingOK: return "Waiting for your OK on screen"
        }
    }

    var body: some View {
        // Two rows: what is happening, in full, then the two buttons. Side by side they squeezed the words out.
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                BotAvatar(bot: bot, size: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Voice chat · \(label)").font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.text)
                    Text(voice.muted && voice.phase == .listening ? "The microphone is off until you unmute."
                         : !voice.heard.isEmpty ? "You: \(voice.heard)"
                         : voice.onDevice ? "Say something. Your speech is turned into text on this phone."
                         : "Say something. To turn speech into text, this phone sends the audio to Apple.")
                        .font(.tiny).foregroundStyle(Theme.muted).lineLimit(3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            HStack(spacing: 8) {
                Button(voice.muted ? "Unmute" : "Mute") { voice.muted.toggle() }.buttonStyle(PillButtonStyle())
                Button("Hang up", action: hangUp).buttonStyle(PillButtonStyle(kind: .danger))
            }
            .padding(.leading, 42)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(RoundedRectangle(cornerRadius: 25, style: .continuous).fill(Theme.float).floatShadow())
        .padding(.horizontal, 14).padding(.top, 8).padding(.bottom, 8)
        .background(Theme.bg)
        .accessibilityElement(children: .contain)
    }
}

/// Dictation: the microphone in the message field. What you say is written into the field as you say it, and
/// nothing is sent until you send it. Stops when you tap again, when you pause for a while, or after a minute.
@MainActor
final class Dictation: ObservableObject {
    @Published private(set) var on = false
    @Published var problem: String?
    /// Called with everything heard so far, each time it grows.
    var heard: (String) -> Void = { _ in }

    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var quiet: Task<Void, Never>?

    func start() async {
        guard !on else { return }
        guard let recognizer, recognizer.isAvailable else { problem = "Dictation is not available on this phone right now."; return }
        let allowed = await withCheckedContinuation { answer in SFSpeechRecognizer.requestAuthorization { answer.resume(returning: $0 == .authorized) } }
        guard allowed else { problem = "Speech recognition is not allowed for KodeBots. You can allow it in the Settings app, under KodeBots."; return }
        guard await AVAudioApplication.requestRecordPermission() else {
            problem = "Microphone access was not allowed. You can allow it in the Settings app, under KodeBots."
            return
        }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { problem = "No microphone is available."; return }
            input.removeTap(onBus: 0)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
            engine.prepare()
            try engine.start()
            self.request = request
            on = true
            restartQuietTimer()
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let text = result?.bestTranscription.formattedString
                let ended = (result?.isFinal ?? false) || error != nil
                Task { @MainActor in
                    guard let self, self.on else { return }
                    if let text, !text.isEmpty { self.heard(text); self.restartQuietTimer() }
                    if ended { self.stop() }
                }
            }
        } catch {
            stop()
            problem = "The microphone could not be started."
        }
    }

    func stop() {
        quiet?.cancel(); quiet = nil
        guard on || request != nil else { return }
        on = false
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio(); request = nil
        task?.cancel(); task = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Eight seconds without a new word ends dictation, so the microphone is never left on by accident.
    private func restartQuietTimer() {
        quiet?.cancel()
        quiet = Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { self?.stop() }
        }
    }
}
