import Foundation

/// A plain "yes" or "no" typed while a Bot waits for an answer on a card, as on the Mac (web/src/yes-no.ts holds the
/// same words). Without this the message would wait in line behind the very card it is meant for. Anything longer is a
/// message for the Bot, and it never means "Always allow".
enum YesNo {
    private static let yes: Set<String> = ["y", "yes", "yep", "yeah", "ok", "okay", "sure", "allow", "allow it", "allow once", "approve", "approved",
                                           "go ahead", "do it", "yes please", "yes go ahead", "כן", "אוקיי", "בסדר", "מאשר", "מאשרת", "אישור"]
    private static let no: Set<String> = ["n", "no", "nope", "no thanks", "deny", "don't", "dont", "don't do it", "לא", "לא תודה"]
    private static let send: Set<String> = ["send", "send it", "שלח", "שלחי"], drop: Set<String> = ["discard", "discard it"]

    /// True for yes, false for no, nil when it is neither.
    static func read(_ text: String, draft: Bool) -> Bool? {
        let plain = text.lowercased().replacingOccurrences(of: "’", with: "'").filter { !".!,".contains($0) }
        let said = plain.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        if yes.contains(said) || (draft && send.contains(said)) { return true }
        if no.contains(said) || (draft && drop.contains(said)) { return false }
        return nil
    }
}
