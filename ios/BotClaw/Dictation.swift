import SwiftUI
import AVFoundation
import Speech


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
