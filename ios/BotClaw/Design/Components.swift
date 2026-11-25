import SwiftUI

/// Buttons are pills, as on the Mac: primary is solid, outlined has a hairline, quiet is a soft fill.
struct PillButtonStyle: ButtonStyle {
    enum Kind { case primary, outlined, quiet, danger }
    var kind: Kind = .outlined
    /// Stretch to the full width and use the taller size (welcome and form screens).
    var wide = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(wide ? .callout : .subheadline, weight: .medium))
            .lineLimit(1)
            .padding(.horizontal, wide ? 20 : 16)
            .padding(.vertical, wide ? 14 : 8)
            .frame(maxWidth: wide ? .infinity : nil)
            .foregroundStyle(foreground)
            .background(background, in: Capsule())
            .overlay(Capsule().strokeBorder(kind == .outlined || kind == .danger ? Theme.line : .clear))
            .opacity(enabled ? (configuration.isPressed ? 0.7 : 1) : 0.45)
            .contentShape(Capsule())
    }

    private var foreground: Color {
        switch kind {
        case .primary: Theme.onSolid
        case .danger: Theme.danger
        default: Theme.text
        }
    }
    private var background: Color {
        switch kind {
        case .primary: Theme.solid
        case .quiet: Theme.raised
        default: .clear
        }
    }
}

/// A round icon button face: 36pt circle inside a 44pt touch target.
struct RoundIcon: View {
    enum Kind { case surface, solid, quiet }
    let symbol: String
    var kind: Kind = .surface
    var size: CGFloat = 36

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.42, weight: .semibold))
            .foregroundStyle(kind == .solid ? Theme.onSolid : Theme.text)
            .frame(width: size, height: size)
            .background(kind == .solid ? Theme.solid : kind == .surface ? Theme.surface : .clear, in: Circle())
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }
}

/// Small grey heading above a group of rows.
struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased()).font(.system(.caption2, weight: .semibold)).tracking(0.7).foregroundStyle(Theme.faint)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The little tag next to a Bot's name ("Daily", "Weekly").
struct LabelChip: View {
    let text: String
    var body: some View {
        Text(text).font(.system(.caption2, weight: .medium)).foregroundStyle(Theme.muted)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Theme.raised, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
    }
}

/// A coloured dot with a word: connected, connecting, not reachable.
struct StatusPill: View {
    enum Tone { case ok, warn, bad }
    let text: String
    var tone: Tone = .ok
    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(text).font(.system(.caption, weight: .medium)).foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
        .background(Theme.surface, in: Capsule())
    }
    private var color: Color { tone == .ok ? Theme.ok : tone == .warn ? Theme.warn : Theme.danger }
}

extension View {
    /// A card inside a chat or a settings group: its own fill, a hairline, 16pt corners.
    func card(padding: CGFloat = 14) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.line))
    }

    /// A text field in a form: soft fill, hairline, 12pt corners.
    func fieldBox() -> some View {
        self.padding(.horizontal, 12).padding(.vertical, 11)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.line))
    }
}

/// A row that darkens while pressed, for lists drawn without the system list.
struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Theme.surface : .clear, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

/// A thin line between rows inside a card.
struct Hairline: View {
    var body: some View { Rectangle().fill(Theme.line).frame(height: 1) }
}

/// A switch with a title and a line of explanation, as in the Mac's Details.
struct ToggleRow: View {
    let title: String
    var hint = ""
    let isOn: Bool
    let set: (Bool) -> Void

    var body: some View {
        Toggle(isOn: Binding(get: { isOn }, set: set)) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.reading).foregroundStyle(Theme.text)
                if !hint.isEmpty { Text(hint).font(.tiny).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true) }
            }
        }
        .tint(Theme.ok)
        .padding(.horizontal, 14).padding(.vertical, 11)
    }
}

/// A labelled input in a form.
struct FormField<Content: View>: View {
    let label: String
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.text)
            content
        }
    }
}

/// A titled group on a details screen: a small label, then its content.
struct DetailSection<Content: View>: View {
    let title: String
    var note = ""
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                SectionLabel(title).fixedSize()
                if !note.isEmpty { Text(note).font(.tiny).foregroundStyle(Theme.faint) }
                Spacer(minLength: 0)
            }
            .padding(.leading, 4)
            content
        }
    }
}

/// A row that opens something: an icon, a title, a quiet detail and an arrow.
struct LinkRow: View {
    let symbol: String
    let title: String
    var detail = ""
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: symbol).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.muted).frame(width: 20)
            Text(title).font(.reading).foregroundStyle(Theme.text).lineLimit(1)
            Spacer(minLength: 8)
            if !detail.isEmpty { Text(detail).font(.tiny).foregroundStyle(Theme.muted).lineLimit(1) }
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.faint)
        }
        .padding(.horizontal, 14).padding(.vertical, 13)
        .contentShape(Rectangle())
    }
}
