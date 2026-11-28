import Foundation

/// Joins what the speech recogniser hears into one growing text.
///
/// Usually each result holds everything said so far. But after a pause the phone's recogniser can start over,
/// with results that hold only what was said since the pause. Taking each result as the whole text then keeps
/// only the last few words. So each result is compared with the one before it: when it carries on from it, it
/// replaces it; when the recogniser has clearly started over, what came before is kept and the new words follow.
struct Transcript {
    /// One result from the recogniser.
    struct Heard {
        var text: String
        /// Where its first word starts and its last word ends in the audio, in seconds. Zero when not known.
        var start: TimeInterval = 0
        var end: TimeInterval = 0
        /// True when the recogniser marked this result as the end of something said (a pause followed).
        var endsUtterance = false
    }

    /// Stretches the recogniser has moved on from.
    private(set) var done = ""
    private var last: Heard?

    /// Everything heard so far.
    var text: String { Self.join(done, last?.text ?? "") }

    mutating func reset() { done = ""; last = nil }

    mutating func add(_ new: Heard) {
        let text = new.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        var new = new
        new.text = text
        if let last, Self.startedOver(from: last, to: new) { done = Self.join(done, last.text) }
        last = new
    }

    static func startedOver(from old: Heard, to new: Heard) -> Bool {
        let was = words(old.text), now = words(new.text)
        guard !was.isEmpty else { return false }
        // Carrying on: the new result begins with everything the old one said. Never a restart, whatever else
        // suggests one, so nothing is ever written twice.
        if now.count >= was.count, Array(now.prefix(was.count)) == was { return false }
        // The new words begin after the old ones ended in the audio, so they cannot be a correction of them.
        if old.end > 0, new.start > old.start + 0.3, new.start >= old.end - 0.1 { return true }
        // The old result closed what was said, and the new one does not repeat it.
        if old.endsUtterance { return true }
        // The text shrank to well under half: a recogniser correcting itself does not throw most words away.
        if was.count >= 3, now.count * 2 <= was.count { return true }
        // A different first word after a few words: corrections change recent words, not the opening.
        if was.count >= 3, now.first != was.first { return true }
        return false
    }

    /// Lower-case words without punctuation, for comparing two results.
    static func words(_ text: String) -> [String] {
        text.lowercased().split(whereSeparator: { $0.isWhitespace })
            .map { $0.filter { $0.isLetter || $0.isNumber } }
            .filter { !$0.isEmpty }
    }

    static func join(_ a: String, _ b: String) -> String {
        if a.isEmpty { return b }
        if b.isEmpty { return a }
        return a + " " + b
    }
}
