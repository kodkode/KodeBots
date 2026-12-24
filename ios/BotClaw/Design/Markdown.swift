import SwiftUI
import Charts

/// Bot-written text laid out as blocks: paragraphs, headings, lists, code, quotes and tables.
/// Nothing a message links to is loaded: images stay as their text, and links open only when tapped.
struct MarkdownText: View {
    let blocks: [Block]
    /// Charts the text holds as ```chart blocks (see web/src/chart.ts), drawn where they were.
    let charts: [ChartSpec]
    /// In a Page: a table with more than six rows gets a filter field.
    let filters: Bool
    /// Buttons the text holds as ```button blocks (see web/src/page-button.ts). They work only where `onButton` is
    /// given, which is in a Page; anywhere else a button is shown as its name and does nothing.
    let buttons: [PageButtonSpec]
    var onButton: ((PageButtonSpec) -> Void)?
    /// Live values the text holds as ```live blocks, drawn only in a Page (where `filters` is on), and what each
    /// shows now, in the same order; nil while the Page shows its saved values.
    let lives: [LiveSpec]
    var liveShown: [LiveShown]?

    /// What a text parsed into, kept so a chat that redraws (a new message, text arriving) does not parse
    /// every visible message again. `keep` is off for text that is still being written.
    private final class Parsed {
        let blocks: [Block]; let charts: [ChartSpec]; let buttons: [PageButtonSpec]; let lives: [LiveSpec]
        init(_ b: [Block], _ c: [ChartSpec], _ p: [PageButtonSpec], _ l: [LiveSpec]) { blocks = b; charts = c; buttons = p; lives = l }
    }
    private static let parsedTexts: NSCache<NSString, Parsed> = { let c = NSCache<NSString, Parsed>(); c.countLimit = 400; return c }()

    init(_ text: String, filters: Bool = false, keep: Bool = true, onButton: ((PageButtonSpec) -> Void)? = nil, liveShown: [LiveShown]? = nil) {
        self.filters = filters
        self.onButton = onButton
        self.liveShown = liveShown
        // A Page and a chat parse the same text differently (only a Page draws live values), so they are kept apart.
        let cacheKey = (filters ? "P\u{1}" + text : text) as NSString
        if keep, let known = Self.parsedTexts.object(forKey: cacheKey) {
            blocks = known.blocks; charts = known.charts; buttons = known.buttons; lives = known.lives
            return
        }
        // Each chart block that reads as a chart is swapped for a marker paragraph before the Markdown is parsed.
        var source = text, found: [ChartSpec] = []
        if text.contains("```chart") {
            let ns = source as NSString
            var pieces: [(NSRange, Int)] = []
            for m in Self.chartPattern.matches(in: source, range: NSRange(location: 0, length: ns.length)) {
                guard let spec = ChartSpec.read(ns.substring(with: m.range(at: 1))) else { continue }
                pieces.append((m.range, found.count)); found.append(spec)
            }
            for (range, index) in pieces.reversed() { source = (source as NSString).replacingCharacters(in: range, with: "\n\nKODEBOTSCHART\(index)\n\n") }
        }
        var read: [LiveSpec] = []
        if filters, source.contains("```live") {
            let ns = source as NSString
            var pieces: [(NSRange, Int)] = []
            for m in LiveSpec.pattern.matches(in: source, range: NSRange(location: 0, length: ns.length)) {
                guard let spec = LiveSpec.read(ns.substring(with: m.range(at: 1))) else { continue }
                pieces.append((m.range, read.count)); read.append(spec)
            }
            for (range, index) in pieces.reversed() { source = (source as NSString).replacingCharacters(in: range, with: "\n\nKODEBOTSLIVE\(index)\n\n") }
        }
        lives = read
        var pressed: [PageButtonSpec] = []
        if source.contains("```button") {
            let ns = source as NSString
            var pieces: [(NSRange, Int)] = []
            for m in Self.buttonPattern.matches(in: source, range: NSRange(location: 0, length: ns.length)) {
                guard let spec = PageButtonSpec.read(ns.substring(with: m.range(at: 1))) else { continue }
                pieces.append((m.range, pressed.count)); pressed.append(spec)
            }
            for (range, index) in pieces.reversed() { source = (source as NSString).replacingCharacters(in: range, with: "\n\nKODEBOTSBUTTON\(index)\n\n") }
        }
        blocks = Self.parse(source)
        charts = found
        buttons = pressed
        if keep { Self.parsedTexts.setObject(Parsed(blocks, charts, buttons, lives), forKey: cacheKey) }
    }

    private static let buttonPattern = try! NSRegularExpression(pattern: "```button[ \\t]*\\n([\\s\\S]*?)\\n```")

    private func buttonIndex(_ block: Block) -> Int? {
        let plain = String(block.text.characters)
        guard plain.hasPrefix("KODEBOTSBUTTON"), let n = Int(plain.dropFirst(14)), n < buttons.count else { return nil }
        return n
    }

    private func liveIndex(_ block: Block) -> Int? {
        let plain = String(block.text.characters)
        guard plain.hasPrefix("KODEBOTSLIVE"), let n = Int(plain.dropFirst(12)), n < lives.count else { return nil }
        return n
    }

    private static let chartPattern = try! NSRegularExpression(pattern: "```chart[ \\t]*\\n([\\s\\S]*?)\\n```")

    private func chartIndex(_ block: Block) -> Int? {
        let plain = String(block.text.characters)
        guard plain.hasPrefix("KODEBOTSCHART"), let n = Int(plain.dropFirst(13)), n < charts.count else { return nil }
        return n
    }

    /// Which way the text as a whole reads: the way of its first block of words.
    private var direction: LayoutDirection? { blocks.lazy.compactMap(\.direction).first }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(blocks) { block in
                // Each block starts from the side its own language starts from: Hebrew from the right, English
                // from the left, also when one message holds both.
                piece(block).modifier(Reading(direction: block.direction, fill: true))
            }
        }
        .modifier(Reading(direction: direction))
        .font(.reading)
        .tint(Theme.mention)
    }

    @ViewBuilder private func piece(_ block: Block) -> some View {
                switch block.kind {
                case .heading(let level):
                    Text(block.text).font(.system(level <= 1 ? .headline : .subheadline, weight: .semibold))
                        .padding(.top, block.id == 0 ? 0 : 3)
                case .listItem(let marker):
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text(marker).foregroundStyle(Theme.muted).monospacedDigit()
                            .frame(minWidth: 14, alignment: .trailing)
                        Text(block.text)
                    }
                    .padding(.leading, CGFloat(block.indent) * 16)
                case .code:
                    CodeBlock(text: block.text, language: block.language)
                case .quote:
                    Text(block.text).foregroundStyle(Theme.muted)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 3) }
                case .rule:
                    Rectangle().fill(Theme.line).frame(height: 1).padding(.vertical, 2)
                case .table:
                    TableBlock(rows: block.rows, alignments: block.alignments, filterable: filters)
                case .paragraph:
                    if let n = chartIndex(block) { ChartBlock(spec: charts[n]) } else if let n = liveIndex(block) {
                        LiveRow(spec: lives[n], shown: liveShown.flatMap { n < $0.count ? $0[n] : nil })
                    } else if let n = buttonIndex(block) {
                        if let onButton {
                            Button { onButton(buttons[n]) } label: { Label(buttons[n].label, systemImage: "play.fill") }
                                .buttonStyle(PillButtonStyle(kind: .primary)).padding(.vertical, 2)
                        } else {
                            Label(buttons[n].label, systemImage: "play.circle").font(.small).foregroundStyle(Theme.muted)
                        }
                    } else {
                        Text(block.text).padding(.leading, CGFloat(block.indent) * 16 + (block.indent > 0 ? 21 : 0))
                    }
                }
    }

    struct Block: Identifiable {
        enum Kind { case paragraph, heading(Int), listItem(String), code, quote, rule, table }
        let id: Int
        var kind: Kind
        var text: AttributedString
        var indent = 0
        /// For a table: its cells row by row (the first row is the header), each column's alignment, and
        /// which table in the source it is, so two tables in a row stay apart.
        var rows: [[AttributedString]] = []
        var alignments: [HorizontalAlignment] = []
        var tableID: Int?
        var rowIDs: [Int] = []
        /// Which way its words read, set once when the text is parsed. Code always reads from the left; a table,
        /// a line and a block with no letters in it go the way of the text around them.
        var direction: LayoutDirection?
        /// For code: what was written after its opening marks ("swift").
        var language = ""
        var isItem: Bool { if case .listItem = kind { true } else { false } }
    }

    static func parse(_ source: String) -> [Block] {
        let options = AttributedString.MarkdownParsingOptions(allowsExtendedAttributes: true, interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let parsed = try? AttributedString(markdown: source, options: options) else {
            return [Block(id: 0, kind: .paragraph, text: AttributedString(source), direction: source.readingDirection)]
        }
        var blocks: [Block] = []
        var lastIntent: PresentationIntent?
        var lastListItem: Int?

        for run in parsed.runs {
            let piece = AttributedString(parsed[run.range])
            guard let intent = run.presentationIntent else {
                // Plain text with no block structure (a single line, say).
                if lastIntent == nil, !blocks.isEmpty { blocks[blocks.count - 1].text += piece }
                else { blocks.append(Block(id: blocks.count, kind: .paragraph, text: piece)) }
                lastIntent = nil
                continue
            }
            if let cell = Self.tableCell(intent) {
                // A table arrives one cell at a time (a cell with bold or a link in it in several runs).
                lastIntent = intent
                lastListItem = nil
                let last = blocks.count - 1
                if last < 0 || blocks[last].tableID != cell.table {
                    blocks.append(Block(id: blocks.count, kind: .table, text: AttributedString(), alignments: cell.alignments, tableID: cell.table))
                }
                let b = blocks.count - 1
                // Rows are told apart by their own identity, so it does not matter how they are numbered.
                if blocks[b].rowIDs.last != cell.row { blocks[b].rowIDs.append(cell.row); blocks[b].rows.append([]) }
                let r = blocks[b].rows.count - 1
                while blocks[b].rows[r].count <= cell.column { blocks[b].rows[r].append(AttributedString()) }
                blocks[b].rows[r][cell.column] += piece
                continue
            }
            if intent == lastIntent, !blocks.isEmpty { blocks[blocks.count - 1].text += piece; continue }
            lastIntent = intent

            var kind = Block.Kind.paragraph
            var lists = 0
            var item: (identity: Int, ordinal: Int)?
            var ordered = false, sawListKind = false
            var language = ""
            // Components run from the innermost block outwards.
            for component in intent.components {
                switch component.kind {
                case .header(let level): kind = .heading(level)
                case .codeBlock(let hint): kind = .code; language = hint ?? ""
                case .blockQuote: if case .paragraph = kind { kind = .quote }
                case .thematicBreak: kind = .rule
                case .listItem(let ordinal): if item == nil { item = (component.identity, ordinal) }
                case .orderedList: lists += 1; if !sawListKind { ordered = true; sawListKind = true }
                case .unorderedList: lists += 1; if !sawListKind { sawListKind = true }
                default: break
                }
            }
            var block = Block(id: blocks.count, kind: kind, text: piece, indent: max(0, lists - 1), language: language)
            if let item, case .paragraph = kind {
                // Only the first paragraph of a list item carries its number or bullet.
                if lastListItem != item.identity {
                    var marker = ordered ? "\(item.ordinal)." : "•"
                    // A task list item ("- [x] done") gets a box instead of its bullet.
                    let start = String(block.text.characters.prefix(4))
                    if !ordered, start == "[x] " || start == "[X] " || start == "[ ] " {
                        marker = start == "[ ] " ? "☐" : "☑"
                        block.text.characters.removeFirst(4)
                    }
                    block.kind = .listItem(marker)
                }
                lastListItem = item.identity
            }
            blocks.append(block)
        }
        // Code blocks arrive with a trailing line break.
        for i in blocks.indices {
            if case .code = blocks[i].kind {
                var text = blocks[i].text
                while let last = text.characters.last, last.isNewline { text.characters.removeLast() }
                blocks[i].text = text
            }
        }
        if blocks.isEmpty { blocks = [Block(id: 0, kind: .paragraph, text: AttributedString(source))] }
        for i in blocks.indices {
            switch blocks[i].kind {
            case .code: blocks[i].direction = .leftToRight
            case .table, .rule: break
            default: blocks[i].direction = String(blocks[i].text.characters).readingDirection
            }
        }
        // A list keeps to one side, the one most of its items begin on: a Hebrew list whose first item opens with
        // an English word keeps its numbers on the right, as in the Mac's window.
        var i = 0
        while i < blocks.count {
            var end = i
            while end < blocks.count, blocks[end].isItem { end += 1 }
            if end > i {
                let sides = blocks[i..<end].compactMap(\.direction), right = sides.filter { $0 == .rightToLeft }.count
                if !sides.isEmpty { for k in i..<end { blocks[k].direction = right * 2 >= sides.count ? .rightToLeft : .leftToRight } }
            }
            i = max(end, i + 1)
        }
        return blocks
    }

    /// Where a run sits if it is inside a table: which table, which row (its identity; the header comes first) and which column.
    static func tableCell(_ intent: PresentationIntent) -> (table: Int, row: Int, column: Int, alignments: [HorizontalAlignment])? {
        var table: Int?, row: Int?, column: Int?
        var alignments: [HorizontalAlignment] = []
        for component in intent.components {
            switch component.kind {
            case .tableCell(let index): column = index
            case .tableHeaderRow, .tableRow: row = component.identity
            case .table(let columns):
                table = component.identity
                alignments = columns.map { switch $0.alignment { case .center: .center; case .right: .trailing; default: .leading } }
            default: break
            }
        }
        guard let table, let row, let column else { return nil }
        return (table, row, column, alignments)
    }
}

/// Code in an answer: its language and a Copy button, and lines that scroll sideways instead of breaking.
private struct CodeBlock: View {
    let text: AttributedString
    let language: String
    @State private var copied = false

    private static let names = ["js": "JavaScript", "javascript": "JavaScript", "ts": "TypeScript", "typescript": "TypeScript", "tsx": "TSX", "jsx": "JSX", "py": "Python", "python": "Python",
                                "sh": "Shell", "bash": "Shell", "zsh": "Shell", "shell": "Shell", "console": "Shell", "json": "JSON", "yaml": "YAML", "yml": "YAML", "html": "HTML", "css": "CSS", "sql": "SQL",
                                "xml": "XML", "csv": "CSV", "md": "Markdown", "markdown": "Markdown", "text": "Text", "txt": "Text", "": "Code"]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(Self.names[language.lowercased()] ?? language.capitalized).font(.tiny).foregroundStyle(Theme.muted).lineLimit(1)
                Spacer(minLength: 8)
                Button {
                    UIPasteboard.general.string = String(text.characters); Haptics.tap(); copied = true
                    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc").font(.tiny).foregroundStyle(Theme.muted)
                        .padding(.vertical, 8).padding(.leading, 12).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityLabel(copied ? "Copied" : "Copy this code")
            }
            .padding(.horizontal, 12)
            Rectangle().fill(Theme.line).frame(height: 0.5)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(text).font(.mono).fixedSize().padding(.horizontal, 12).padding(.vertical, 10)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.side, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// A Markdown table: header row shaded, thin lines between cells, sideways scrolling when it is wider than
/// the message.
private struct TableBlock: View {
    let rows: [[AttributedString]]
    let alignments: [HorizontalAlignment]
    var filterable = false
    @State private var query = ""

    /// The header, then the rows that contain what is typed in the filter field.
    private var shown: [Int] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        return rows.indices.filter { $0 == 0 || q.isEmpty || rows[$0].contains { String($0.characters).lowercased().contains(q) } }
    }

    /// Inside a sideways ScrollView a Text is offered no width, so it would stay on one line and spill out of its
    /// row. Each column is given a set width instead: as wide as its widest cell on one line, at most 220 points,
    /// and longer cells wrap inside it, making their row taller.
    private func widths(_ columns: Int) -> [CGFloat] {
        let body = UIFont.preferredFont(forTextStyle: .footnote)
        let head = UIFont.systemFont(ofSize: body.pointSize, weight: .semibold)
        return (0..<columns).map { c in
            let widest = rows.indices.map { r -> CGFloat in
                guard c < rows[r].count else { return 0 }
                let plain = String(rows[r][c].characters)
                return ceil((plain as NSString).size(withAttributes: [.font: r == 0 ? head : body]).width) + 2
            }.max() ?? 0
            return min(220, max(30, widest))
        }
    }

    var body: some View {
        let columns = rows.map(\.count).max() ?? 0
        let width = widths(columns)
        VStack(alignment: .leading, spacing: 6) {
        if filterable, rows.count > 7 {
            TextField("Filter \(rows.count - 1) rows", text: $query)
                .font(.footnote).textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(Theme.side, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .frame(maxWidth: 260)
        }
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(shown, id: \.self) { r in
                    // A thin line between rows. Cells have no box of their own: a short cell beside a wrapped
                    // one would leave its box short.
                    if r > 0 { Rectangle().fill(Theme.line).frame(height: r == 1 ? 1 : 0.5).gridCellColumns(max(1, columns)) }
                    GridRow {
                        ForEach(0..<columns, id: \.self) { c in
                            let text = c < rows[r].count ? rows[r][c] : AttributedString()
                            let align = c < alignments.count ? alignments[c] : .leading
                            Text(text)
                                .font(r == 0 ? .system(.footnote, weight: .semibold) : .footnote)
                                .monospacedDigit()
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(width: width[c], alignment: Alignment(horizontal: align, vertical: .top))
                                .padding(.horizontal, 8).padding(.vertical, 6)
                        }
                    }
                    .background { if r == 0 { Rectangle().fill(Theme.raised) } }   // a plain style would take the bubble's rounded shape
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(Theme.line, lineWidth: 1) }
        }
        }
    }
}

/// A chart a Bot drew in Markdown as a ```chart block: bar, line or pie, the same spec the Mac draws (web/src/chart.ts).
/// A button on a Page, after you confirm: it runs one routine of the Bot that owns the Page, or makes one call in a
/// connected app (then `connector` and `tool` are set and `routine` is empty). The same block the Mac reads, see
/// web/src/page-button.ts; the server runs only what the Page really holds.
struct PageButtonSpec: Hashable, Identifiable {
    let label: String
    let routine: String
    var connector = ""
    var tool = ""
    /// The call's arguments as JSON, laid out to be read: what the question shows, and what is sent back.
    var arguments = "{}"
    var id: String { routine + "\u{1}" + connector + "\u{1}" + tool + "\u{1}" + arguments + "\u{1}" + label }
    var isCall: Bool { routine.isEmpty }

    /// The most a call's arguments may be, as compact JSON (MAX_CALL on the Mac).
    static let maxCall = 1000

    static func read(_ json: String) -> PageButtonSpec? {
        guard let data = json.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        func text(_ key: String, _ max: Int) -> String { String(((object[key] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(max)) }
        let label = text("label", 60), routine = text("routine", 120)
        if !routine.isEmpty { return PageButtonSpec(label: label.isEmpty ? "Run \(routine)" : label, routine: routine) }
        let connector = text("connector", 200), tool = text("tool", 200)
        guard !connector.isEmpty, !tool.isEmpty else { return nil }
        let args: [String: Any]
        if let given = object["arguments"] { guard let dict = given as? [String: Any] else { return nil }; args = dict } else { args = [:] }
        guard let compact = try? JSONSerialization.data(withJSONObject: args, options: [.withoutEscapingSlashes]),
              (String(data: compact, encoding: .utf8) ?? "").utf16.count <= maxCall,
              let pretty = try? JSONSerialization.data(withJSONObject: args, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]),
              let shown = String(data: pretty, encoding: .utf8) else { return nil }
        return PageButtonSpec(label: label.isEmpty ? "\(tool) in \(connector)" : label, routine: "", connector: connector, tool: tool, arguments: shown)
    }

    /// The arguments as the object to send.
    var argumentsObject: [String: Any] { (try? JSONSerialization.jsonObject(with: Data(arguments.utf8)) as? [String: Any]) ?? [:] }
}

/// A live value on a Page: a ```live block (see web/src/page-button.ts). `value` is what was saved with the Page.
struct LiveSpec: Hashable {
    let label: String, connector: String, tool: String, arguments: String, path: String, value: String

    static let pattern = try! NSRegularExpression(pattern: "```live[ \\t]*\\n([\\s\\S]*?)\\n```")

    static func read(_ json: String) -> LiveSpec? {
        guard let data = json.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        func text(_ key: String, _ max: Int) -> String { String(((object[key] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(max)) }
        let label = text("label", 60), connector = text("connector", 200), tool = text("tool", 200), path = text("path", 120)
        guard !label.isEmpty, !connector.isEmpty, !tool.isEmpty else { return nil }
        guard path.isEmpty || path.range(of: "^[A-Za-z0-9_.\\- ]+$", options: .regularExpression) != nil else { return nil }
        let args: [String: Any]
        if let given = object["arguments"] { guard let dict = given as? [String: Any] else { return nil }; args = dict } else { args = [:] }
        guard let compact = try? JSONSerialization.data(withJSONObject: args, options: [.sortedKeys, .withoutEscapingSlashes]),
              let arguments = String(data: compact, encoding: .utf8), arguments.utf16.count <= PageButtonSpec.maxCall else { return nil }
        var saved = ""
        if let s = object["value"] as? String { saved = s } else if let n = object["value"] as? NSNumber, !(object["value"] is Bool) { saved = n.stringValue }
        return LiveSpec(label: label, connector: connector, tool: tool, arguments: arguments, path: path, value: oneLine(saved))
    }

    /// Every live value a Page holds, in order: the same list the Page's text is drawn from.
    static func all(in content: String) -> [LiveSpec] {
        guard content.contains("```live") else { return [] }
        let ns = content as NSString
        return pattern.matches(in: content, range: NSRange(location: 0, length: ns.length)).compactMap { read(ns.substring(with: $0.range(at: 1))) }
    }

    /// What a Page reads live, as one string: a choice made for a Page holds only while this stays the same.
    static func fingerprint(_ lives: [LiveSpec]) -> String {
        lives.map { $0.connector.lowercased() + "\n" + $0.tool + "\n" + $0.arguments }.sorted().joined(separator: "\n\n")
    }

    /// One plain line, at most 60 characters: an app's answer is text from outside.
    static func oneLine(_ s: String) -> String {
        let flat = s.unicodeScalars.map { $0.properties.generalCategory == .control || $0.properties.generalCategory == .format ? " " : String($0) }.joined()
            .split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return flat.count > 60 ? String(flat.prefix(59)) + "…" : flat
    }
}

/// What a live value shows now: the app's answer, or why its saved value stays.
struct LiveShown: Decodable, Hashable {
    var value: String?
    var why: String?
    var reading: Bool?
    /// From the server: the app has not answered yet.
    var wait: Bool?

    var reason: String? {
        switch why {
        case "missing": "not connected"
        case "off": "app is off"
        case "rule": "not always allowed"
        case "writes": "changes things"
        case "failed": "no answer"
        case "path": "nothing at that place"
        case "many": "too many"
        default: nil
        }
    }
    /// The same reason as a whole sentence, shown on a tap.
    var explained: String? {
        switch why {
        case "missing": "That app is not connected."
        case "off": "That app is not switched on for this Bot."
        case "rule": "This is read live only once you have answered “Always allow” for this tool, on the Mac. Ask the Bot to use it once in chat to get the card."
        case "writes": "The app says this tool changes things there, so a Page never calls it by itself."
        case "failed": "The app did not answer."
        case "path": "The app answered, but not with a value at the place this block names."
        case "many": "A Page reads at most 12 values live."
        default: nil
        }
    }
}

/// A live value in a Page: a row of one fixed height, so nothing moves when the answer arrives.
struct LiveRow: View {
    let spec: LiveSpec
    let shown: LiveShown?
    @State private var telling = false

    var body: some View {
        let live = shown?.value != nil
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(spec.label).font(.callout).foregroundStyle(Theme.text).lineLimit(1)
                HStack(spacing: 5) {
                    if live { Circle().fill(Color.green).frame(width: 6, height: 6) }
                    Text(live ? "Live" : shown?.reading == true ? "Reading…" : shown?.reason.map { "Saved · \($0)" } ?? "Saved")
                        .font(.small).foregroundStyle(Theme.muted).lineLimit(1)
                }
            }
            .layoutPriority(1)   // the reason is read whole; a long value shrinks first
            Spacer(minLength: 8)
            Text((live ? LiveSpec.oneLine(shown?.value ?? "") : spec.value).isEmpty ? "–" : (live ? LiveSpec.oneLine(shown?.value ?? "") : spec.value))
                .font(.system(.title3, weight: .semibold)).foregroundStyle(Theme.text).lineLimit(1).minimumScaleFactor(0.6)
                .frame(minWidth: 56, alignment: .trailing)
        }
        .padding(.horizontal, 14).frame(height: 62)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture { if !live, shown?.explained != nil { telling = true } }
        .alert("Showing the saved value", isPresented: $telling) { Button("OK", role: .cancel) {} } message: { Text(shown?.explained ?? "") }
        .accessibilityElement(children: .combine)
        .accessibilityHint(!live && shown?.explained != nil ? "Says why the saved value is shown" : "")
    }
}

struct ChartSpec: Decodable {
    struct Series: Decodable { let name: String; let values: [Double] }
    let type: String
    let title: String?
    let labels: [String]
    let series: [Series]

    static func read(_ json: String) -> ChartSpec? {
        guard let data = json.data(using: .utf8), let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = raw["type"] as? String, ["bar", "line", "pie"].contains(type),
              let labels = (raw["labels"] as? [Any])?.prefix(60).map({ "\($0)" }), !labels.isEmpty,
              let list = raw["series"] as? [[String: Any]] else { return nil }
        let series = list.prefix(type == "pie" ? 1 : 6).map { s -> Series in
            let values = (s["values"] as? [Any]) ?? []
            return Series(name: "\(s["name"] ?? "")", values: labels.indices.map { i in i < values.count ? ((values[i] as? NSNumber)?.doubleValue ?? Double("\(values[i])") ?? 0) : 0 })
        }
        guard !series.isEmpty else { return nil }
        return ChartSpec(type: type, title: (raw["title"] as? String).map { String($0.prefix(120)) }, labels: Array(labels), series: Array(series))
    }
}

private struct ChartBlock: View {
    let spec: ChartSpec
    private struct Point: Identifiable { let id: Int; let label: String; let series: String; let value: Double }
    private static let palette: [Color] = ["#1285ff", "#ff9800", "#00b865", "#ff309d", "#9359ff", "#04a898"].map { Color(hex: $0) }

    private var points: [Point] {
        spec.series.enumerated().flatMap { si, s in
            spec.labels.indices.map { i in Point(id: si * 1000 + i, label: spec.labels[i], series: s.name.isEmpty ? "Value" : s.name, value: s.values[i]) }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let title = spec.title { Text(title).font(.footnote.weight(.semibold)) }
            chart
                .chartForegroundStyleScale(range: Self.palette)
                .chartLegend(spec.series.count > 1 || spec.type == "pie" ? .visible : .hidden)
                .frame(height: spec.type == "pie" ? 220 : 200)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var chart: some View {
        switch spec.type {
        case "pie":
            Chart(points.filter { $0.id < 1000 }) { p in
                SectorMark(angle: .value("Value", max(0, p.value)), angularInset: 1).foregroundStyle(by: .value("Label", p.label))
            }
        case "line":
            Chart(points) { p in
                LineMark(x: .value("Label", p.label), y: .value("Value", p.value)).foregroundStyle(by: .value("Series", p.series))
                PointMark(x: .value("Label", p.label), y: .value("Value", p.value)).foregroundStyle(by: .value("Series", p.series)).symbolSize(20)
            }
        default:
            Chart(points) { p in
                BarMark(x: .value("Label", p.label), y: .value("Value", p.value)).foregroundStyle(by: .value("Series", p.series)).position(by: .value("Series", p.series))
            }
        }
    }
}

extension StringProtocol {
    /// Which way a text reads, by its first letter that has a direction of its own, as Unicode's rule for plain
    /// text has it: right to left for Hebrew, Arabic and the other scripts written that way, left to right for
    /// any other letter. Nil when it holds no letters (numbers, emoji, punctuation).
    var readingDirection: LayoutDirection? {
        for scalar in unicodeScalars {
            switch scalar.value {
            case 0x0590...0x08FF, 0xFB1D...0xFDFF, 0xFE70...0xFEFF, 0x10800...0x10FFF, 0x1E800...0x1EFFF:
                if scalar.properties.isAlphabetic { return .rightToLeft }
            default:
                if scalar.properties.isAlphabetic { return .leftToRight }
            }
        }
        return nil
    }
}

/// Lays its content out the way its text reads, when that is not the way of what surrounds it. With `fill`, the
/// content also takes the full width, so that it starts from its own side; without, it keeps its own width.
struct Reading: ViewModifier {
    let direction: LayoutDirection?
    var fill = false
    @Environment(\.layoutDirection) private var around

    // One shape whatever the direction: a view that changed shape when its text changed direction would be
    // made anew, and a text field made anew loses the keyboard.
    func body(content: Content) -> some View {
        let differs = direction != nil && direction != around
        content
            .frame(maxWidth: fill && differs ? .infinity : nil, alignment: .leading)
            .environment(\.layoutDirection, direction ?? around)
    }
}
