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
    @State private var check: (fingerprint: String, short: String)?

    private var canScan: Bool { DataScannerViewController.isSupported && DataScannerViewController.isAvailable }
    private var ready: Bool { !host.trimmingCharacters(in: .whitespaces).isEmpty && Int(port) != nil && code.count >= 6 }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(spacing: 10) {
                        AvatarView(color: "#5f8df0", shape: "blob", size: 72)
                        Text("Connect to your Mac").font(.title2.weight(.semibold))
                        Text("On the Mac, open KodeBots, go to Settings, then Phone. Switch phone access on and choose Pair a phone.")
                            .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity).padding(.vertical, 8)
                }
                .listRowBackground(Color.clear)

                if canScan {
                    Section { Button { scanning = true } label: { Label("Scan the code on the Mac", systemImage: "qrcode.viewfinder") } }
                }

                Section(canScan ? "Or type the details in" : "Details shown on the Mac") {
                    LabeledContent("Mac address") {
                        TextField("192.168.1.20", text: $host).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.numbersAndPunctuation).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Port") {
                        TextField("8797", text: $port).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                    }
                    LabeledContent("Pairing code") {
                        TextField("From the Mac", text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled().font(.body.monospaced()).multilineTextAlignment(.trailing)
                    }
                }

                Section {
                    Button { Task { await lookUp() } } label: {
                        HStack { Text("Continue"); if busy { Spacer(); ProgressView() } }
                    }
                    .disabled(!ready || busy)
                } footer: {
                    Text("Your phone and Mac must be on the same Wi-Fi. Nothing is sent anywhere else.")
                }
            }
            .navigationTitle("KodeBots")
            .navigationBarTitleDisplayMode(.inline)
            .sheet(isPresented: $scanning) {
                QRScanner { text in
                    scanning = false
                    guard let payload = try? JSONDecoder().decode(PairingPayload.self, from: Data(text.utf8)) else { model.error = "That is not a KodeBots pairing code."; return }
                    Task { await finish(host: payload.host, port: payload.port, fingerprint: payload.fp, code: payload.code) }
                }
                .ignoresSafeArea()
            }
            .alert("Does this match your Mac?", isPresented: Binding(get: { check != nil }, set: { if !$0 { check = nil } })) {
                Button("It matches") {
                    if let check { Task { await finish(host: host.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 0, fingerprint: check.fingerprint, code: code) } }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Check code: \(check?.short ?? "")\n\nThe Mac shows the same code under “Check on the phone”. If they differ, cancel: something else answered at that address.")
            }
        }
    }

    /// Typed-in pairing: look at who answers at that address and show its check code. Nothing is trusted yet.
    private func lookUp() async {
        busy = true; defer { busy = false }
        do {
            let fp = try await Client.fingerprint(host: host.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 0)
            let short = stride(from: 0, to: 16, by: 4).map { i in String(fp.uppercased().dropFirst(i).prefix(4)) }.joined(separator: " ")
            check = (fp, short)
        } catch { model.error = error.localizedDescription }
    }

    private func finish(host: String, port: Int, fingerprint: String, code: String) async {
        busy = true; defer { busy = false }
        do { try await model.pair(host: host, port: port, fingerprint: fingerprint, code: code.uppercased()) }
        catch { model.error = error.localizedDescription }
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
