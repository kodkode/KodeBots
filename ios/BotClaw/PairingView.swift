import SwiftUI
import VisionKit

/// First screen: connect this phone to KodeBots on the Mac.
/// Scanning the Mac's QR code carries its identity. Typing the details in instead shows a short check
/// code that the user compares with the Mac's screen before anything is trusted.
struct PairingView: View {
    @EnvironmentObject private var model: AppModel
    @State private var host = ""
    @State private var port = "8797"
    @State private var code = ""
    @State private var busy = false
    @State private var scanning = false
    @State private var typingIn = false
    @State private var check: (fingerprint: String, short: String)?
    /// A problem while the typed-in form is open. It is shown on the form itself: an alert raised from the
    /// screen underneath would close the form to show itself.
    @State private var problem: String?

    private var canScan: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }
    private var ready: Bool { !host.trimmingCharacters(in: .whitespaces).isEmpty && Int(port) != nil && code.count >= 6 }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()
            FloatingBots().ignoresSafeArea()
            VStack(spacing: 0) {
                Spacer()
                Text("KodeBots").font(.system(size: 36, weight: .semibold)).tracking(-0.8).foregroundStyle(Theme.text)
                    .accessibilityAddTraits(.isHeader)
                Text("Your team of Bots, in your pocket.\nThey keep working on your Mac.")
                    .font(.callout).foregroundStyle(Theme.muted).multilineTextAlignment(.center).padding(.top, 8)
                VStack(spacing: 10) {
                    if canScan {
                        Button("Scan the code on your Mac") { scanning = true }.buttonStyle(PillButtonStyle(kind: .primary, wide: true))
                        Button("Type the details in") { typingIn = true }.buttonStyle(PillButtonStyle(kind: .quiet, wide: true))
                    } else {
                        Button("Connect to your Mac") { typingIn = true }.buttonStyle(PillButtonStyle(kind: .primary, wide: true))
                    }
                }
                .padding(.top, 30).padding(.horizontal, 44)
                Spacer()
                Text("On the Mac, open KodeBots, then Settings, Phone, and choose Pair a phone. Both must be on the same Wi-Fi.")
                    .font(.small).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
                    .padding(.horizontal, 44).padding(.bottom, 26)
            }
        }
        .sheet(isPresented: $scanning) {
            QRScanner { text in
                scanning = false
                guard let payload = try? JSONDecoder().decode(PairingPayload.self, from: Data(text.utf8)) else { model.error = "That is not a KodeBots pairing code."; return }
                Task { await finish(host: payload.host, port: payload.port, fingerprint: payload.fp, code: payload.code) }
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $typingIn) { details }
    }

    /// The typed-in route: the three values the Mac shows next to its QR code.
    private var details: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Text("Type in what the Mac shows under Settings, Phone, Pair a phone.")
                        .font(.reading).foregroundStyle(Theme.muted)
                    field("Mac address") {
                        TextField("192.168.1.20", text: $host).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.numbersAndPunctuation)
                    }
                    field("Port") { TextField("8797", text: $port).keyboardType(.numberPad) }
                    field("Pairing code") {
                        TextField("From the Mac", text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled().font(.system(.callout, design: .monospaced))
                    }
                    Button { Task { await lookUp() } } label: {
                        HStack(spacing: 8) { if busy { ProgressView().tint(Theme.onSolid) }; Text("Continue") }
                    }
                    .buttonStyle(PillButtonStyle(kind: .primary, wide: true)).disabled(!ready || busy).padding(.top, 4)
                    Text("Nothing is sent anywhere except to your Mac.").font(.small).foregroundStyle(Theme.faint).frame(maxWidth: .infinity)
                }
                .padding(20)
            }
            .background(Theme.bg)
            .navigationTitle("Connect to your Mac")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { typingIn = false } } }
            .alert("Does this match your Mac?", isPresented: Binding(get: { check != nil }, set: { if !$0 { check = nil } })) {
                Button("It matches") {
                    if let check { Task { await finish(host: host.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 0, fingerprint: check.fingerprint, code: code) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Check code: \(check?.short ?? "")\n\nThe Mac shows the same code under “Check on the phone”. If they differ, cancel: something else answered at that address.")
            }
            .alert("KodeBots", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(problem ?? "") }
        }
        .tint(Theme.text)
        .presentationDetents([.large])
    }

    private func field(_ label: String, @ViewBuilder input: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.text)
            input().font(.callout).foregroundStyle(Theme.text).fieldBox()
        }
    }

    /// Typed-in pairing: look at who answers at that address and show its check code. Nothing is trusted yet.
    private func lookUp() async {
        busy = true; defer { busy = false }
        do {
            let fp = try await Client.fingerprint(host: host.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 0)
            let short = stride(from: 0, to: 16, by: 4).map { i in String(fp.uppercased().dropFirst(i).prefix(4)) }.joined(separator: " ")
            check = (fp, short)
        } catch { report(error) }
    }

    private func finish(host: String, port: Int, fingerprint: String, code: String) async {
        busy = true; defer { busy = false }
        do { try await model.pair(host: host, port: port, fingerprint: fingerprint, code: code.uppercased()) }
        catch { report(error) }
    }

    private func report(_ error: Error) {
        if typingIn { problem = error.localizedDescription } else { model.error = error.localizedDescription }
    }
}

/// Bots drifting around the edges of the welcome screen, some half off it.
private struct FloatingBots: View {
    private let bots: [(color: String, shape: String, x: CGFloat, y: CGFloat, size: CGFloat, tilt: Double)] = [
        ("#6fc16d", "circle", 0.20, 0.17, 62, -8),
        ("#e3a637", "square", 0.80, 0.25, 58, 12),
        ("#d5534a", "hex", 0.07, 0.69, 64, -14),
        ("#5f8df0", "cloud", 0.95, 0.75, 70, 8),
        ("#de5598", "blob", 0.50, 0.985, 78, 0),
    ]
    var body: some View {
        GeometryReader { area in
            ForEach(bots.indices, id: \.self) { i in
                let bot = bots[i]
                AvatarView(color: bot.color, shape: bot.shape, size: bot.size)
                    .rotationEffect(.degrees(bot.tilt))
                    .position(x: area.size.width * bot.x, y: area.size.height * bot.y)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Camera view that reports the first QR code it sees.
struct QRScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])], isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }
    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void
        private var done = false
        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }
        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !done else { return }
            for case .barcode(let code) in added { if let text = code.payloadStringValue { done = true; scanner.stopScanning(); onCode(text); return } }
        }
    }
}
