import SwiftUI
import Speech
import AVFoundation
import NaturalLanguage

/// Voice chat: a spoken back-and-forth with one Bot, as on the Mac. What you say is turned into text by the Mac's
/// own Hebrew and English models (or, until they are ready, by this phone) and sent as an ordinary message marked
/// as spoken, so everything stays in the conversation and the Bot answers briefly. The Bot's answer is read aloud a
/// sentence at a time while it is still being written, and then the phone listens again. Speech never answers an
/// approval card or a sign-in form: the phone says it is waiting, and the card is answered on screen.
@MainActor
final class VoiceSession: NSObject, ObservableObject {
    enum Phase { case preparing, listening, thinking, speaking, waitingOK }
    @Published private(set) var phase = Phase.preparing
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

    /// What the Mac says about its speech models when asked to get them ready.
    struct Readiness {
        /// The Mac has the models, so it can turn speech into text.
        var hearing: Bool
        /// They are in memory now. Starting them takes about 20 seconds when they have not been used for a while.
        var loaded: Bool
        /// Why the last try to load them failed, if it did.
        var problem: String
    }

    /// Sends what was heard as a message; false if it did not go out.
    var send: (String) async -> Bool = { _ in false }
    /// The chat as it is now, so the answer can be told apart from what was there before.
    var currentItems: () -> [ChatItem] = { [] }
    /// A sentence or two in the Mac's natural voice, as audio; nil if the Mac cannot make it.
    var speech: (String) async -> Data? = { _ in nil }
    /// Has the Mac load its voices and models, and says how far along it is. Nil if the Mac did not answer.
    var warm: () async -> Readiness? = { nil }
    /// What was said in a WAV recording and its language, worked out by the Mac; nil if the Mac could not. The second
    /// argument is the language of the last thing said in the call, for words too short to tell by their sound.
    var transcribe: (Data, String) async -> (text: String, language: String)? = { _, _ in nil }

    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recorder: SpeechRecorder?
    /// The room's background level as the last turn left it, so only the first turn has to measure it.
    private var room: Float?
    /// The language of the last thing said in this call, by you or the Bot ("he" or "en").
    private var lastLanguage = Locale.preferredLanguages.first?.hasPrefix("he") == true ? "he" : ""
    private let synth = AVSpeechSynthesizer()
    private var afterSpeech: [ObjectIdentifier: () -> Void] = [:]
    private var pause: Task<Void, Never>?
    private var partial = ""
    private var transcript = Transcript()
    private var alive = false
    private var scripted = false

    /// The turn being answered, from the moment something was said until its answer has been spoken.
    private struct Turn {
        /// The items already taken note of, and the time of the newest one when the turn began: older messages that
        /// load when the chat is scrolled back are not part of the answer.
        var seen: Set<String>
        var after: Double
        var began = Date()
        /// The Bot was seen working.
        var ran = false
        /// Something of its answer was given to the voice.
        var said = false
        /// "I need your OK" was said for the card now waiting.
        var card = false
        /// When the Bot was first seen to be done with nothing read aloud.
        var ended: Date?
    }
    private var turn: Turn?
    private var reader = ReplyReader()
    private var running = false
    private var waitingOnCard = false

    /// One piece of an answer waiting to be spoken, with the Mac's audio for it on its way, if the Mac is to read it.
    private struct Piece { let text: String; let audio: Task<Data?, Never>? }
    private var queue: [Piece] = []
    private var speaking: Task<Void, Never>?
    /// Pieces in a row the Mac could not make. After two, the phone's own voice reads the rest of the call.
    private var macFailures = 0
    private var player: AVAudioPlayer?
    private var playerDone: CheckedContinuation<Bool, Never>?

    func start() async {
        alive = true
        phase = .preparing
        heard = ""
        synth.delegate = self
        macFailures = 0
        room = nil
        turn = nil
        transcribing = false
        onDevice = recognizer?.supportsOnDeviceRecognition ?? false
        #if DEBUG
        // For checking the loop where there is no microphone: "-voiceSay <text>" acts as if that was heard.
        if let line = UserDefaults.standard.string(forKey: "voiceSay") {
            scripted = true
            phase = .listening
            try? await Task.sleep(for: .seconds(1.5))
            if alive, phase == .listening { await said(line) }
            return
        }
        #endif
        // The Mac's models take about 20 seconds to start when they have not been used for a while. Until they are
        // loaded the bar says "Getting ready" and the phone does not listen, so nothing is said to models that
        // cannot hear yet.
        var hears = false
        for tries in 0..<90 {
            guard let ready = await warm(), alive, ready.hearing else { break }
            if ready.loaded { hears = true; break }
            if tries > 0, !ready.problem.isEmpty { break }   // loading them failed: the phone hears this call
            try? await Task.sleep(for: .seconds(1))
        }
        guard alive else { return }
        macHears = hears
        if macHears {
            guard await AVAudioApplication.requestRecordPermission() else {
                problem = "Microphone access was not allowed, so voice chat cannot hear you. You can allow it in the Settings app, under KodeBots."
                return
            }
            phase = .listening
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
        if phase == .preparing { phase = .listening }
        listen()
    }

    func stop() {
        alive = false
        turn = nil
        stopListening()
        stopSpeaking()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// Called whenever the chat changes, with the message the Bot is writing now ("" when it is not writing). The
    /// answer is read aloud as it is written: each sentence once it is whole, then whatever is left when the message
    /// is finished. If the Bot is waiting for an OK, that is said once.
    func advance(running: Bool, items: [ChatItem], writing: String, waitingOnCard: Bool) {
        self.running = running
        self.waitingOnCard = waitingOnCard
        guard alive, var turn else { return }
        if running { turn.ran = true }
        var say: [String] = []
        for item in items where !turn.seen.contains(item.id) {
            turn.seen.insert(item.id)
            if item.ts >= turn.after, item.kind == "assistant" || item.kind == "error" { say += reader.finished(item.text ?? "") }
        }
        say += reader.writing(writing)
        if waitingOnCard, !turn.card { say.append("I need your OK on screen to continue.") }
        turn.card = waitingOnCard
        if !say.isEmpty { turn.said = true }
        self.turn = turn
        for piece in say { enqueue(piece) }
        settle()
    }

    /// Where the turn stands, worked out afresh whenever something changes or the voice falls silent. The turn is
    /// over, and the phone listens again, once the Bot has stopped and everything it wrote has been spoken.
    private func settle() {
        guard alive, var turn else { return }
        if waitingOnCard { phase = .waitingOK; return }
        if speaking != nil { phase = .speaking; return }
        // A message that went out but was never seen to start is given twenty seconds before listening again.
        if running || (!turn.ran && !turn.said && Date().timeIntervalSince(turn.began) < 20) { phase = .thinking; return }
        if !turn.said {
            // The Bot stopped with nothing read aloud. Its last message can be noticed a moment after it stops.
            guard let ended = turn.ended else {
                turn.ended = Date()
                self.turn = turn
                later(1.5)
                return
            }
            if Date().timeIntervalSince(ended) < 1.4 { return }
        }
        self.turn = nil
        phase = .listening
        listen()
    }

    private func later(_ seconds: Double) {
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            self?.settle()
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
            let recorder = SpeechRecorder(engine: engine, room: room)
            recorder.finished = { [weak self, weak recorder] samples in
                guard let self, let recorder, self.recorder === recorder else { return }
                self.room = recorder.room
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
        let wav = SpeechRecorder.wav(samples)
        var heard = await transcribe(wav, lastLanguage)
        if heard == nil, alive {
            // One request that did not get through is not a reason to stop using the Mac's hearing: try once more.
            try? await Task.sleep(for: .milliseconds(500))
            heard = await transcribe(wav, lastLanguage)
        }
        transcribing = false
        guard alive, phase == .listening, !muted else { return }
        guard let heard else {
            // The Mac could not hear this, twice: the phone hears the rest of this call.
            await listenOnPhone()
            return
        }
        let said = heard.text.trimmingCharacters(in: .whitespacesAndNewlines)
        // No words in it: a noise, perhaps one that has just started in the room, so the room is measured again.
        if said.isEmpty { room = nil; listen(); return }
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
        let items = currentItems()
        reader.reset()
        turn = Turn(seen: Set(items.map(\.id)), after: items.map(\.ts).max() ?? 0)
        phase = .thinking
        if await send(text) { later(20.5) } else if alive { turn = nil; phase = .listening; listen() }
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

    /// Adds a piece of the answer to what is being spoken. English and Hebrew are read by the Mac's natural voices,
    /// asked for at once so the audio is ready when its turn comes. Other languages, and any piece the Mac cannot
    /// make, are read by the phone's own voice.
    private func enqueue(_ text: String) {
        stopListening()
        let hebrew = Self.isHebrew(text)
        lastLanguage = hebrew ? "he" : "en"
        // A few words are often guessed wrong ("OK." comes out as Polish), so only a longer piece can be another language.
        let other = !hebrew && text.count >= 25 && ![nil, .hebrew].contains(Self.language(of: text))
        let fetch = speech
        let audio: Task<Data?, Never>? = macFailures >= 2 || other ? nil : Task {
            if let made = await fetch(text) { return made }
            try? await Task.sleep(for: .milliseconds(400))
            return Task.isCancelled ? nil : await fetch(text)
        }
        queue.append(Piece(text: text, audio: audio))
        if speaking == nil { speaking = Task { [weak self] in await self?.speakQueue() } }
    }

    private func speakQueue() async {
        while alive, !Task.isCancelled, !queue.isEmpty {
            let piece = queue.removeFirst()
            let audio = await piece.audio?.value
            if Task.isCancelled { return }
            if let audio {
                macFailures = 0
                basicVoice = false
                if await play(audio) || Task.isCancelled { continue }
            } else if piece.audio != nil {
                macFailures += 1
            }
            await sayOnPhone(piece.text)
        }
        guard !Task.isCancelled else { return }
        speaking = nil
        settle()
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

    /// Stops whatever is being said and drops what was waiting to be.
    private func stopSpeaking() {
        speaking?.cancel(); speaking = nil
        for piece in queue { piece.audio?.cancel() }
        queue = []
        player?.stop()
        finishPlaying(false)
        synth.stopSpeaking(at: .immediate)
        let waiting = afterSpeech
        afterSpeech = [:]
        for done in waiting.values { done() }
    }

    /// A reply cut into pieces to fetch one at a time: the first sentence alone, so speech starts soon, then
    /// sentences gathered up to a few hundred characters. A very long sentence is cut at a space.
    nonisolated static func parts(of text: String) -> [String] {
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

    /// Reads a piece with the phone's own voice, and returns when it has been said (or stopped).
    private func sayOnPhone(_ line: String) async {
        let utterance = AVSpeechUtterance(string: line)
        let voice = Self.bestVoice(for: line)
        utterance.voice = voice
        utterance.rate = min(AVSpeechUtteranceMaximumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * Float(VoicePrefs.current.speed))
        basicVoice = voice.map { $0.quality == .default } ?? true
        let id = ObjectIdentifier(utterance)
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            afterSpeech[id] = { done.resume() }
            synth.speak(utterance)
            // If the phone never reports that it finished speaking, carry on anyway rather than sit silent.
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(Double(min(150, 6 + line.count / 8))))
                self?.spoke(id)
            }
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

    /// True when the text is mostly Hebrew letters, which the Mac's Hebrew voice reads.
    static func isHebrew(_ text: String) -> Bool {
        let hebrew = text.unicodeScalars.filter { (0x0590...0x05FF).contains($0.value) }.count
        let latin = text.unicodeScalars.filter { $0.isASCII && $0.properties.isAlphabetic }.count
        return hebrew > 0 && hebrew >= latin
    }

    /// A reply as it should be spoken: no code, no markdown signs, link text without its address.
    nonisolated static func plain(_ markdown: String) -> String {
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
    @AppStorage(VoicePrefs.voiceKey) private var voiceName = "af_heart"
    @AppStorage(VoicePrefs.speedKey) private var speed = 1.0
    @AppStorage(VoicePrefs.languageKey) private var language = ""

    private var label: String {
        switch voice.phase {
        case .preparing: return "Calling…"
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
                    Text(voice.phase == .preparing ? "Your Mac is loading its speech models. It takes a few seconds."
                         : voice.muted && voice.phase == .listening ? "The microphone is off until you unmute."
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
                Spacer(minLength: 0)
                // How the call sounds and listens. A change takes effect from the next sentence.
                Menu {
                    Picker("Voice", selection: $voiceName) { ForEach(VoicePrefs.voices, id: \.id) { Text($0.name).tag($0.id) } }.pickerStyle(.menu)
                    Picker("Speed", selection: $speed) { ForEach(VoicePrefs.speeds, id: \.value) { Text($0.name).tag($0.value) } }.pickerStyle(.menu)
                    Picker("Language", selection: $language) {
                        Text("Hebrew and English").tag("")
                        Text("English only").tag("en")
                        Text("Hebrew only").tag("he")
                    }
                    .pickerStyle(.menu)
                } label: {
                    Image(systemName: "slider.horizontal.3").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.text)
                        .frame(width: 38, height: 38).background(Theme.raised.opacity(0.8), in: Circle())
                }
                .accessibilityLabel("Voice settings")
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

/// Turns a Bot's reply into pieces to speak while it is still being written, so the first sentence is heard as soon
/// as it exists instead of after the whole reply. It is told the text of the message being written each time it
/// grows, and each finished message, in whatever order they are noticed, and never gives the same words twice.
/// The same rules run in the Mac's interface (ReplyReader in web/src/voice.ts).
struct ReplyReader {
    private var raw = ""              // the message being written, as far as it has been seen
    private var taken = 0             // how much of it has been given out, in UTF-16 units
    private var done: [String] = []   // messages given out in full from their writing, whose finished form is still to come
    private var left = 1500           // the most that is read aloud of one turn

    /// A new turn starts.
    mutating func reset() { self = ReplyReader() }

    /// The message being written, so far; "" when none is. Returns the pieces that are now ready to be spoken.
    mutating func writing(_ text: String) -> [String] {
        var out: [String] = []
        // It is not a longer form of what was seen: that message is finished, and this is the next one, or nothing.
        if !raw.isEmpty, !text.hasPrefix(raw) {
            out += pieces((raw as NSString).substring(from: taken))
            done.append(raw)
            raw = ""; taken = 0
        }
        guard !text.isEmpty else { return out }
        raw = text
        let end = Self.sentencesEnd(text, from: taken)
        if end > taken {
            out += pieces((text as NSString).substring(with: NSRange(location: taken, length: end - taken)))
            taken = end
        }
        return out
    }

    /// A finished message. Returns what of it has not been given out yet.
    mutating func finished(_ text: String) -> [String] {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let at = done.firstIndex(where: { $0.trimmingCharacters(in: .whitespacesAndNewlines) == trimmed }) {
            done.remove(at: at)
            return []
        }
        if !raw.isEmpty, text.hasPrefix(raw) {   // noticed before the end of its writing was
            let rest = (text as NSString).substring(from: taken)
            raw = ""; taken = 0
            return pieces(rest)
        }
        return pieces(text)
    }

    private static let ends = try! NSRegularExpression(pattern: #"[.!?…]+["'”’)\]*_]*\s+|\n+"#)

    /// Where the last whole sentence after `from` ends in a text that may still grow; `from` if there is none yet.
    /// A sentence ends at its full stop only once something follows it ("3." may become "3.5"), and never inside code.
    static func sentencesEnd(_ text: String, from: Int) -> Int {
        let whole = text as NSString
        guard from < whole.length else { return from }
        var end = from
        if let last = ends.matches(in: text, range: NSRange(location: from, length: whole.length - from)).last { end = last.range.upperBound }
        let before = whole.substring(to: end) as NSString
        let fences = before.components(separatedBy: "```").count - 1
        if fences % 2 == 1 { end = max(from, before.range(of: "```", options: .backwards).location) }
        return end
    }

    private mutating func pieces(_ text: String) -> [String] {
        var out: [String] = []
        for piece in VoiceSession.parts(of: VoiceSession.plain(text)) {
            guard left > 0, piece.unicodeScalars.contains(where: { $0.properties.isAlphabetic || $0.properties.numericType != nil }) else { continue }
            out.append(String(piece.prefix(left)))
            left -= piece.count
        }
        return out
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
    /// Called when listening stops, by itself or because it was stopped.
    var ended: () -> Void = {}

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
        ended()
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
