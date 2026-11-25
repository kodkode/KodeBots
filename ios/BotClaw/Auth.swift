import LocalAuthentication

/// Asks for Face ID, Touch ID or the passcode before something that cannot be undone.
enum Auth {
    static func confirm(_ reason: String) async -> Bool {
        let context = LAContext()
        var problem: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &problem) else {
            // A phone with no passcode at all has nothing to ask for; the on-screen confirmation is the only check.
            return problem?.code == LAError.passcodeNotSet.rawValue
        }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}
