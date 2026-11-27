import SwiftUI

/// Bot-written text laid out as blocks: paragraphs, headings, lists, code, quotes and tables.
/// Nothing a message links to is loaded: images stay as their text, and links open only when tapped.
struct MarkdownText: View {
    let blocks: [Block]

    init(_ text: String) { blocks = Self.parse(text) }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(blocks) { block in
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
                    Text(block.text).font(.mono)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.side, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                case .quote:
                    Text(block.text).foregroundStyle(Theme.muted)
                        .padding(.leading, 10)
                        .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 3) }
                case .rule:
                    Rectangle().fill(Theme.line).frame(height: 1).padding(.vertical, 2)
                case .table:
                    TableBlock(rows: block.rows, alignments: block.alignments)
                case .paragraph:
                    Text(block.text).padding(.leading, CGFloat(block.indent) * 16 + (block.indent > 0 ? 21 : 0))
                }
            }
        }
        .font(.reading)
        .tint(Theme.mention)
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
    }

    static func parse(_ source: String) -> [Block] {
        let options = AttributedString.MarkdownParsingOptions(allowsExtendedAttributes: true, interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        guard let parsed = try? AttributedString(markdown: source, options: options) else {
            return [Block(id: 0, kind: .paragraph, text: AttributedString(source))]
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
            // Components run from the innermost block outwards.
            for component in intent.components {
                switch component.kind {
                case .header(let level): kind = .heading(level)
                case .codeBlock: kind = .code
                case .blockQuote: if case .paragraph = kind { kind = .quote }
                case .thematicBreak: kind = .rule
                case .listItem(let ordinal): if item == nil { item = (component.identity, ordinal) }
                case .orderedList: lists += 1; if !sawListKind { ordered = true; sawListKind = true }
                case .unorderedList: lists += 1; if !sawListKind { sawListKind = true }
                default: break
                }
            }
            var block = Block(id: blocks.count, kind: kind, text: piece, indent: max(0, lists - 1))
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
        return blocks.isEmpty ? [Block(id: 0, kind: .paragraph, text: AttributedString(source))] : blocks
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

/// A Markdown table: header row shaded, thin lines between cells, sideways scrolling when it is wider than
/// the message.
private struct TableBlock: View {
    let rows: [[AttributedString]]
    let alignments: [HorizontalAlignment]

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
        ScrollView(.horizontal, showsIndicators: false) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(rows.indices, id: \.self) { r in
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
