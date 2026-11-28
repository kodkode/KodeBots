import SwiftUI
import Speech
import AVFoundation
import NaturalLanguage

/// Voice chat: a spoken back-and-forth with one Bot, as on the Mac. What you say is turned into text by the Mac's
/// own Hebrew and English models (or, until they are ready, by this phone) and sent as an ordinary message, so
/// everything stays in the conversation; the Bot's answer is read aloud and then the phone listens again. Speech
/// never answers an approval card or a sign-in form: the phone says it is waiting, and the card is answered on screen.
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
    /// True when the last answer was read with a basic voice because no Enhanced or Premium one is installed.
    @Published private(set) var basicVoice = false
    /// True when the Mac turns what you say into text; false while its models are not ready and the phone does it.
    @Published private(set) var macHears = false
    /// True while the Mac is writing down what you just said.
    @Published private(set) var transcribing = false

    /// Sends what was heard as a message; false if it did not go out.
    var send: (String) async -> Bool = { _ in false }
    /// The newest item in the chat, so the answer can be told apart from what was there before.
    var newestItem: () -> String? = { nil }
    /// A sentence or two in the Mac's natural voice, as audio; nil if the Mac cannot make it.
    var speech: (String) async -> Data? = { _ in nil }
    /// Has the Mac load its voices and models, so the first turn is not kept waiting. True if the Mac can hear.
    var warm: () async -> Bool = { false }
    /// What was said in a WAV recording and its language, worked out by the Mac; nil if the Mac could not. The second
    /// argument is the language of the last thing said in the call, for words too short to tell by their sound.
    var transcribe: (Data, String) async -> (text: String, language: String)? = { _, _ in nil }

    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recorder: SpeechRecorder?
    /// The language of the last thing said in this call, by you or the Bot ("he" or "en").
    private var lastLanguage = Locale.preferredLanguages.first?.hasPrefix("he") == true ? "he" : ""
    private let synth = AVSpeechSynthesizer()
    private var afterSpeech: [ObjectIdentifier: () -> Void] = [:]
    private var pause: Task<Void, Never>?
    private var partial = ""
    private var transcript = Transcript()
    private var lastSeen: String?
    private var sentFromEmpty = false
    private var alive = false
    private var scripted = false
    /// False once the Mac could not make speech in this call; the phone's own voice reads the rest of it.
    private var naturalVoice = true
    private var playback: Task<Void, Never>?
    private var player: AVAudioPlayer?
    private var playerDone: CheckedContinuation<Bool, Never>?

    func start() async {
        alive = true
        phase = .listening
        heard = ""
        synth.delegate = self
        naturalVoice = true
        transcribing = false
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
        macHears = await warm()
        guard alive else { return }
        if macHears {
            guard await AVAudioApplication.requestRecordPermission() else {
                problem = "Microphone access was not allowed, so voice chat cannot hear you. You can allow it in the Settings app, under KodeBots."
                return
            }
            listen()
            return
        }
        await listenOnPhone()
    }

    /// Until the Mac's models are ready, or if the Mac cannot hear for a moment, this phone turns speech into text.
    private func listenOnPhone() async {
        macHears = false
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
        stopPlayback()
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
        guard alive, !muted, !scripted, phase == .listening, task == nil, recorder == nil, !transcribing else { return }
        if macHears { listenForMac(); return }
        guard let recognizer else { return }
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
            transcript.reset()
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
                let heard = result.map(Transcript.Heard.init)
                let ended = (result?.isFinal ?? false) || error != nil
                Task { @MainActor in self?.recognised(heard, ended: ended) }
            }
        } catch {
            stopListening()
            problem = "The microphone could not be started, so voice chat cannot hear you."
        }
    }

    /// Records what you say, and once you pause, has the Mac write it down.
    private func listenForMac() {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers, .allowBluetoothHFP])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            let recorder = SpeechRecorder(engine: engine)
            recorder.finished = { [weak self, weak recorder] samples in
                guard let self, let recorder, self.recorder === recorder else { return }
                Task { await self.heardForMac(samples) }
            }
            try recorder.start()
            self.recorder = recorder
        } catch {
            stopListening()
            problem = "The microphone could not be started, so voice chat cannot hear you."
        }
    }

    private func heardForMac(_ samples: [Float]) async {
        guard alive, phase == .listening, !muted else { return }
        stopListening()
        transcribing = true
        let heard = await transcribe(SpeechRecorder.wav(samples), lastLanguage)
        transcribing = false
        guard alive, phase == .listening, !muted else { return }
        guard let heard else {
            // The Mac could not hear this time: the phone hears the rest of this call.
            await listenOnPhone()
            return
        }
        let said = heard.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if said.isEmpty { listen(); return }
        lastLanguage = heard.language
        await self.said(said)
    }

    private func recognised(_ result: Transcript.Heard?, ended: Bool) {
        guard alive, phase == .listening, task != nil else { return }
        if let result, !result.text.isEmpty {
            transcript.add(result)
            let text = transcript.text
            partial = text
            heard = text
            // A pause of a second and a half ends what you are saying.
            pause?.cancel()
            pause = Task { [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                guard !Task.isCancelled, let self else { return }
                // Let go of this timer before finishing: finishing stops listening, which cancels the timer, and
                // sending from a cancelled task drops the message without a word.
                self.pause = nil
                await self.finish()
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
        recorder?.stop(); recorder = nil
        pause?.cancel(); pause = nil
        partial = ""
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        request?.endAudio(); request = nil
        task?.cancel(); task = nil
    }

    private func say(_ text: String, then: @escaping () -> Void) {
        stopListening()
        stopPlayback()
        let line = String(text.prefix(1500))
        guard !line.isEmpty else { then(); return }
        // English and Hebrew are read by the Mac's natural voices. Other languages, and any time the Mac cannot, by the phone's own.
        let language = Self.language(of: line)
        lastLanguage = language == .hebrew ? "he" : "en"
        guard naturalVoice, language == nil || language == .hebrew else { sayOnPhone(line, then: then); return }
        let parts = Self.parts(of: line)
        playback = Task { [weak self] in
            guard let self else { return }
            let done = await self.playNatural(parts)
            guard !Task.isCancelled, self.alive else { return }
            if done == parts.count { then() } else { self.sayOnPhone(parts[done...].joined(separator: " "), then: then) }
        }
    }

    /// Plays the parts in the Mac's voice, fetching the next while one plays. Returns how many were played.
    private func playNatural(_ parts: [String]) async -> Int {
        let fetch = speech
        var next: Task<Data?, Never>? = Task { await fetch(parts[0]) }
        for i in parts.indices {
            let audio = await next?.value
            if Task.isCancelled { return i }
            guard let audio else { naturalVoice = false; return i }   // the Mac could not: the phone reads the rest
            next = i + 1 < parts.count ? Task { [part = parts[i + 1]] in await fetch(part) } : nil
            basicVoice = false
            guard await play(audio) else { return i }
        }
        return parts.count
    }

    /// Plays one piece of audio to the end. False if it could not be played or was stopped.
    private func play(_ audio: Data) async -> Bool {
        guard let player = try? AVAudioPlayer(data: audio) else { return false }
        player.delegate = self
        self.player = player
        return await withCheckedContinuation { done in
            playerDone = done
            guard player.play() else { finishPlaying(false); return }
            // If the phone never reports the end, carry on anyway rather than sit silent.
            let limit = player.duration + 3
            Task { [weak self, weak player] in
                try? await Task.sleep(for: .seconds(limit))
                if let self, let player, self.player === player { self.finishPlaying(true) }
            }
        }
    }

    private func finishPlaying(_ played: Bool) {
        player = nil
        playerDone?.resume(returning: played)
        playerDone = nil
    }

    private func stopPlayback() {
        playback?.cancel(); playback = nil
        player?.stop()
        finishPlaying(false)
    }

    /// A reply cut into pieces to fetch one at a time: the first sentence alone, so speech starts soon, then
    /// sentences gathered up to a few hundred characters. A very long sentence is cut at a space.
    static func parts(of text: String) -> [String] {
        let tokenizer = NLTokenizer(unit: .sentence)
        tokenizer.string = text
        var sentences: [String] = []
        tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
            var s = text[range].trimmingCharacters(in: .whitespacesAndNewlines)
            while s.count > 400 {
                let cut = s.prefix(400).lastIndex(of: " ") ?? s.index(s.startIndex, offsetBy: 400)
                sentences.append(String(s[..<cut]))
                s = s[cut...].trimmingCharacters(in: .whitespaces)
            }
            if !s.isEmpty { sentences.append(s) }
            return true
        }
        var out: [String] = []
        for s in sentences {
            if out.count > 1 || (out.count == 1 && out[0].count < 60), let last = out.last, last.count + s.count < 300 {
                out[out.count - 1] = last + " " + s
            } else {
                out.append(s)
            }
        }
        return out.isEmpty ? [text] : out
    }

    private func sayOnPhone(_ line: String, then: @escaping () -> Void) {
        let utterance = AVSpeechUtterance(string: line)
        let voice = Self.bestVoice(for: line)
        utterance.voice = voice
        basicVoice = voice.map { $0.quality == .default } ?? true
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

    /// The language the text is clearly written in, if that is not English; nil for English or when it is
    /// unclear. A word or two is often guessed wrong ("OK." comes out as Polish), so only a sure guess counts.
    static func language(of text: String) -> NLLanguage? {
        let detector = NLLanguageRecognizer()
        detector.processString(text)
        guard let (language, sure) = detector.languageHypotheses(withMaximum: 1).first, language != .english, sure >= 0.6 else { return nil }
        return language
    }

    /// The most natural voice installed on this phone for the language the text is written in. Asking for a voice by
    /// language alone gets the basic compact one even when an Enhanced or Premium voice is installed.
    static func bestVoice(for text: String) -> AVSpeechSynthesisVoice? {
        let preferred = Locale.preferredLanguages.first ?? "en-US"
        let language = language(of: text)?.rawValue ?? String(preferred.prefix(while: { $0 != "-" }))
        let rank: (AVSpeechSynthesisVoiceQuality) -> Int = { $0 == .premium ? 3 : $0 == .enhanced ? 2 : 1 }
        let candidates = AVSpeechSynthesisVoice.speechVoices().filter {
            $0.language.hasPrefix(language) && !$0.voiceTraits.contains(.isNoveltyVoice) && !$0.voiceTraits.contains(.isPersonalVoice)
        }
        // Best quality first; between equals, the one for this phone's own region (en-US over en-IN, say).
        return candidates.max { a, b in
            (rank(a.quality), a.language == preferred ? 1 : 0) < (rank(b.quality), b.language == preferred ? 1 : 0)
        } ?? AVSpeechSynthesisVoice(language: preferred)
    }

    /// A reply as it should be spoken: no code, no markdown signs, link text without its address.
    static func plain(_ markdown: String) -> String {
        var s = markdown.replacingOccurrences(of: "```[\\s\\S]*?```", with: " (code omitted) ", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\[([^\\]]+)\\]\\([^)]+\\)", with: "$1", options: .regularExpression)
        s = s.replacingOccurrences(of: "[*_`#>|]", with: "", options: .regularExpression)
        return s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
    }
}

extension VoiceSession: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in if self.player === player { self.finishPlaying(flag) } }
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
        case .listening: return voice.muted ? "Muted" : voice.transcribing ? "Writing down what you said" : "Listening"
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
                         : voice.macHears ? "Say something, in Hebrew or English. Your Mac turns your speech into text."
                         : voice.onDevice ? "Say something. Your speech is turned into text on this phone."
                         : "Say something. To turn speech into text, this phone sends the audio to Apple.")
                        .font(.tiny).foregroundStyle(Theme.muted).lineLimit(3)
                    if voice.basicVoice {
                        Text("For a more natural voice, download a Premium voice in Settings → Accessibility → Spoken Content → Voices.")
                            .font(.tiny).foregroundStyle(Theme.muted).lineLimit(3)
                    }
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
    private var transcript = Transcript()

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
            transcript.reset()
            on = true
            restartQuietTimer()
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let heard = result.map(Transcript.Heard.init)
                let ended = (result?.isFinal ?? false) || error != nil
                Task { @MainActor in
                    guard let self, self.on else { return }
                    if let heard, !heard.text.isEmpty {
                        self.transcript.add(heard)
                        self.heard(self.transcript.text)
                        self.restartQuietTimer()
                    }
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

extension Transcript.Heard {
    init(_ result: SFSpeechRecognitionResult) {
        let segments = result.bestTranscription.segments
        self.init(text: result.bestTranscription.formattedString,
                  start: segments.first?.timestamp ?? 0,
                  end: segments.last.map { $0.timestamp + $0.duration } ?? 0,
                  endsUtterance: result.speechRecognitionMetadata != nil)
    }
}
