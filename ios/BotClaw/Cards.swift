import SwiftUI

/// A Bot asks you something and offers answers to tap: each choice is a lettered row, as on the Mac.
/// Tapping one sends it as your next message. Typing your own answer in the message field closes the card.
struct QuestionCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    @State private var sending: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(item.text ?? "").font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                .fixedSize(horizontal: false, vertical: true)
            if item.status == "pending" {
                VStack(spacing: 8) {
                    ForEach(Array(item.options.enumerated()), id: \.offset) { index, option in
                        Button {
                            sending = option
                            Haptics.tap()
                            Task {
                                await model.call("POST", "/questions/\(item.id)", ["answer": option])
                                sending = nil
                            }
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text(letter(index)).font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.muted)
                                    .frame(width: 24, height: 24).background(Theme.card, in: Circle())
                                Text(option).font(.reading).foregroundStyle(Theme.text).multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                                if sending == option { ProgressView().controlSize(.small) }
                            }
                            .padding(.horizontal, 12).padding(.vertical, 11)
                            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(.plain).disabled(sending != nil)
                        .accessibilityLabel("Answer \(letter(index)): \(option)")
                    }
                }
                Text("Or write your own answer below.").font(.tiny).foregroundStyle(Theme.faint)
            } else if item.status == "answered", let answer = item.answer, !answer.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.ok)
                    Text("Answered · \(answer)").font(.small).foregroundStyle(Theme.muted).lineLimit(2)
                }
            } else {
                Text("Question closed").font(.small).foregroundStyle(Theme.muted)
            }
        }
        .chatCard()
    }

    private func letter(_ index: Int) -> String { String(UnicodeScalar(UInt8(65 + min(index, 25)))) }
}

/// A Bot noticed something you ask for again and again, and offers to do it on a schedule. Add makes the
/// routine; Dismiss closes the card. Nothing runs until you add it.
struct SuggestedCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "clock.arrow.2.circlepath").font(.system(size: 12, weight: .semibold))
                Text("Suggested routine").font(.tiny)
            }
            .foregroundStyle(Theme.muted)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.name ?? "Routine").font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
                if let when = item.scheduleText, !when.isEmpty {
                    Text(when.prefix(1).uppercased() + when.dropFirst()).font(.small).foregroundStyle(Theme.muted)
                }
            }
            if let prompt = item.prompt, !prompt.isEmpty {
                Text(prompt).font(.small).foregroundStyle(Theme.text).lineLimit(6)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            if let why = item.why, !why.isEmpty { Text(why).font(.small).foregroundStyle(Theme.muted) }
            switch item.status {
            case "pending":
                HStack(spacing: 8) {
                    Button("Add routine") { decide(true) }.buttonStyle(PillButtonStyle(kind: .primary))
                    Button("Dismiss") { decide(false) }.buttonStyle(PillButtonStyle())
                }
                .disabled(busy).padding(.top, 2)
            case "added":
                HStack(spacing: 6) {
                    Image(systemName: "checkmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Theme.ok)
                    Text("Added to routines").font(.small).foregroundStyle(Theme.muted)
                }
            default:
                Text("Dismissed").font(.small).foregroundStyle(Theme.muted)
            }
        }
        .chatCard()
    }

    private func decide(_ add: Bool) {
        busy = true
        Task {
            await model.call("POST", "/suggestions/\(item.id)", ["add": add], detailsOf: item.botId)
            busy = false
        }
    }
}

/// A file a Bot hands you: its name and size, and a tap opens it. A picture shows as a picture.
struct FileCard: View {
    let item: ChatItem

    var body: some View {
        let path = item.path ?? ""
        VStack(alignment: .leading, spacing: 8) {
            if PictureStore.isImage(path) {
                PictureStrip(paths: [path])
            } else {
                NavigationLink(value: Route.file(path)) {
                    HStack(spacing: 12) {
                        Image(systemName: Self.symbol(for: path)).font(.system(size: 18, weight: .medium)).foregroundStyle(Theme.muted)
                            .frame(width: 44, height: 44).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.name ?? FileView.shortName(path)).font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text).lineLimit(1)
                            Text([Self.kind(of: path), item.size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) } ?? ""]
                                .filter { !$0.isEmpty }.joined(separator: " · ")).font(.tiny).foregroundStyle(Theme.muted)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.trim)
                    }
                    .chatCard(padding: 12)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("File \(item.name ?? FileView.shortName(path)). Opens.")
            }
            if let note = item.note, !note.isEmpty { Text(note).font(.small).foregroundStyle(Theme.muted).padding(.leading, 4) }
        }
    }

    static func kind(of path: String) -> String {
        let ext = (path as NSString).pathExtension.uppercased()
        return ext.isEmpty ? "File" : ext
    }
    static func symbol(for path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "pdf": "doc.richtext"
        case "csv", "xlsx", "xls", "tsv": "tablecells"
        case "md", "txt", "rtf", "doc", "docx": "doc.text"
        case "zip", "gz", "tar": "doc.zipper"
        case "mp3", "wav", "m4a": "waveform"
        case "mp4", "mov": "film"
        case "json", "js", "ts", "py", "swift", "html", "css", "sh": "chevron.left.forwardslash.chevron.right"
        default: "doc"
        }
    }
}

/// A voice chat that ended: how long it was and, on a tap, what each of you said.
struct CallCard: View {
    let item: ChatItem
    let bot: Bot?
    @State private var open = false

    private var length: String {
        let seconds = Int(item.seconds ?? 0)
        if seconds < 60 { return "\(max(1, seconds)) sec" }
        return "\(seconds / 60) min" + (seconds % 60 > 0 && seconds < 600 ? " \(seconds % 60) sec" : "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Image(systemName: "phone.fill").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.muted)
                    .frame(width: 40, height: 40).background(Theme.surface, in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text("Voice chat").font(.system(.callout, weight: .medium)).foregroundStyle(Theme.text)
                    Text(length).font(.tiny).foregroundStyle(Theme.muted)
                }
                Spacer(minLength: 4)
                if !item.lines.isEmpty {
                    Button(open ? "Hide transcript" : "Show transcript") { withAnimation(.snappy(duration: 0.2)) { open.toggle() } }
                        .buttonStyle(PillButtonStyle(kind: .quiet))
                }
            }
            if open {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(item.lines.enumerated()), id: \.offset) { _, line in
                        VStack(alignment: .leading, spacing: 1) {
                            Text(line.who == "you" ? "You" : (bot?.name ?? "Bot")).font(.system(.caption, weight: .semibold)).foregroundStyle(Theme.muted)
                            Text(line.text).font(.small).foregroundStyle(Theme.text).textSelection(.enabled)
                        }
                    }
                }
                .padding(.top, 2)
            }
        }
        .chatCard(padding: 12)
    }
}

/// An email or chat message a Bot prepared: read it, change the subject or the text if needed, then Send or Discard.
/// Nothing goes out until Send; what you changed is what is sent, and the Bot is told.
struct DraftCard: View {
    @EnvironmentObject private var model: AppModel
    let item: ChatItem
    @State private var values: [String: String] = [:]
    @State private var busy = false

    private func value(_ f: DraftField) -> String { values[f.key] ?? f.value }
    private var edited: Bool { item.draft.contains { $0.editable && value($0) != $0.value } }

    var body: some View {
        let title = item.title ?? ""
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(item.origin == "chat" ? "Draft · needs your OK" : "Draft · started without you").font(.tiny).foregroundStyle(Theme.muted)
                Text(title.prefix(1).uppercased() + title.dropFirst()).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text)
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(item.draft.filter { !$0.long }) { f in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(f.label).font(.small).foregroundStyle(Theme.muted).frame(width: 58, alignment: .leading)
                        if f.editable {
                            TextField(f.label, text: Binding(get: { value(f) }, set: { values[f.key] = $0 }))
                                .font(.reading).foregroundStyle(Theme.text)
                                .textInputAutocapitalization(f.key == "subject" || f.key == "title" ? .sentences : .never)
                                .autocorrectionDisabled(f.key != "subject" && f.key != "title")
                        } else {
                            Text(f.value).font(.reading).foregroundStyle(Theme.text).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    Hairline()
                }
                let bodies = item.draft.filter { $0.long }
                ForEach(bodies) { f in
                    if bodies.count > 1 { Text(f.label).font(.tiny).foregroundStyle(Theme.muted) }
                    TextField(f.label, text: Binding(get: { value(f) }, set: { values[f.key] = $0 }), axis: .vertical)
                        .lineLimit(3...12).font(.reading).foregroundStyle(Theme.text)
                        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
            .disabled(busy)
            if let reason = item.reason, !reason.isEmpty { Text(reason).font(.small).foregroundStyle(Theme.muted) }
            if let warning = item.warning, !warning.isEmpty {
                Text(warning).font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.warn)
                    .padding(.horizontal, 10).padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.warnBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            HStack(spacing: 8) {
                Button(edited ? "Send with my edits" : "Send") {
                    busy = true; Haptics.tap()
                    let edits = Dictionary(uniqueKeysWithValues: item.draft.filter { $0.editable }.map { ($0.key, value($0)) })
                    Task { await model.decide(item.id, allow: true, edits: edits); busy = false }
                }
                .buttonStyle(PillButtonStyle(kind: .primary))
                Button("Discard") { busy = true; Task { await model.decide(item.id, allow: false); busy = false } }.buttonStyle(PillButtonStyle())
            }
            .disabled(busy).padding(.top, 2)
            Text("To stop drafting for this tool, answer on the Mac.").font(.tiny).foregroundStyle(Theme.faint)
        }
        .chatCard()
    }
}
