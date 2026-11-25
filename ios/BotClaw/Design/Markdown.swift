import SwiftUI

/// Bot-written text laid out as blocks: paragraphs, headings, lists, code and quotes.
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
                case .paragraph:
                    Text(block.text).padding(.leading, CGFloat(block.indent) * 16 + (block.indent > 0 ? 21 : 0))
                }
            }
        }
        .font(.reading)
        .tint(Theme.mention)
    }

    struct Block: Identifiable {
        enum Kind { case paragraph, heading(Int), listItem(String), code, quote, rule }
        let id: Int
        var kind: Kind
        var text: AttributedString
        var indent = 0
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
                if lastListItem != item.identity { block.kind = .listItem(ordered ? "\(item.ordinal)." : "•") }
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
}
