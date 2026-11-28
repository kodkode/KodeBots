import AVFoundation

/// Records one thing said, for the Mac to turn into text: it waits for speech, keeps it, and stops after a pause.
/// Speech is told apart from quiet by loudness, measured against the room's own background noise, so a fan or
/// a street does not count as talking. What it hands over is 16 kHz mono, the rate Whisper listens at.
final class SpeechRecorder {
    static let rate = 16000.0
    /// How long a pause ends what you are saying.
    private static let pause = 1.3
    /// Less sound than this is a cough or a click, not something said ("yes" is about a quarter of a second).
    private static let shortest = 0.2
    /// The first moment of each turn only measures the room, so the background is known before speech is looked for.
    private static let measuring = 0.4
    /// Whisper hears 30 seconds at a time, so a long turn is ended a little before that.
    private static let longest = 25.0

    /// Called on the main thread with what was said.
    var finished: (([Float]) -> Void)?

    private let engine: AVAudioEngine
    private let target = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)!
    private let lock = NSLock()
    // Everything below is only touched on the microphone's own thread, while the lock is held.
    private var converter: AVAudioConverter?
    private var before: [Float] = []        // the moment just before speech started, so the first sound is not cut
    private var kept: [Float] = []
    private var speaking = false
    private var loudRun = 0                 // samples in a row that were loud, before speech is accepted as started
    private var voiced = 0
    private var quiet = 0
    private var noise: Float = 0.004
    private var measured = 0
    private var measuredLevel: Float = 0
    private var done = false

    init(engine: AVAudioEngine) { self.engine = engine }

    func start() throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw NSError(domain: "SpeechRecorder", code: 1) }
        prepare(for: format)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in self?.take(buffer) }
        engine.prepare()
        try engine.start()
    }

    func stop() {
        lock.lock(); done = true; lock.unlock()
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
    }

    /// Sets up the conversion from the microphone's format. Separate from start() so a test can feed a recording.
    func prepare(for format: AVAudioFormat) { converter = AVAudioConverter(from: format, to: target) }

    /// One piece of what the microphone heard.
    func take(_ buffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }
        guard !done, let chunk = convert(buffer), !chunk.isEmpty else { return }
        let level = (chunk.reduce(Float(0)) { $0 + $1 * $1 } / Float(chunk.count)).squareRoot()
        let rate = Int(Self.rate)
        if Double(measured) < Self.measuring * Self.rate {
            measuredLevel += level * Float(chunk.count)
            measured += chunk.count
            if Double(measured) >= Self.measuring * Self.rate { noise = max(noise, measuredLevel / Float(measured)) }
            return
        }
        let loud = level > max(0.012, noise * 2.2)
        if !speaking {
            // The background level follows the room while nobody speaks: quickly down, slowly up, so a steady
            // fan or street becomes background within a few seconds while a voice still stands out.
            noise = level < noise ? noise * 0.7 + level * 0.3 : noise + (level - noise) * 0.02
            before.append(contentsOf: chunk)
            if before.count > rate * 3 / 10 { before.removeFirst(before.count - rate * 3 / 10) }
            loudRun = loud ? loudRun + chunk.count : 0
            guard loudRun >= rate * 15 / 100 else { return }
            speaking = true
            kept = before
            voiced = loudRun
            quiet = 0
            return
        }
        kept.append(contentsOf: chunk)
        if loud { voiced += chunk.count; quiet = 0 } else { quiet += chunk.count }
        let paused = Double(quiet) >= Self.pause * Self.rate
        if paused && Double(voiced) < Self.shortest * Self.rate {
            // Only a short noise: start waiting again.
            speaking = false; kept = []; before = []; loudRun = 0
            return
        }
        guard paused || Double(kept.count) >= Self.longest * Self.rate else { return }
        done = true
        let said = kept
        DispatchQueue.main.async { [weak self] in self?.finished?(said) }
    }

    private func convert(_ buffer: AVAudioPCMBuffer) -> [Float]? {
        guard let converter else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * Self.rate / buffer.format.sampleRate) + 16
        guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return nil }
        var given = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, let data = out.floatChannelData else { return nil }
        return Array(UnsafeBufferPointer(start: data[0], count: Int(out.frameLength)))
    }

    /// The samples as a 16-bit mono WAV file.
    static func wav(_ samples: [Float]) -> Data {
        var data = Data(capacity: 44 + samples.count * 2)
        func add<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        data.append(contentsOf: Array("RIFF".utf8)); add(36 + bytes); data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8)); add(UInt32(16)); add(UInt16(1)); add(UInt16(1))
        add(UInt32(rate)); add(UInt32(rate * 2)); add(UInt16(2)); add(UInt16(16))
        data.append(contentsOf: Array("data".utf8)); add(bytes)
        for s in samples { add(Int16(max(-1, min(1, s)) * Float(Int16.max))) }
        return data
    }
}
