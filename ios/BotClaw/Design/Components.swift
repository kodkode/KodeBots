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
            .padding(.vertical, wide ? 15 : 9)
            .frame(maxWidth: wide ? .infinity : nil)
            .foregroundStyle(foreground)
            .background(background, in: Capsule())

            // A pill gives a little under the finger and springs back, so a tap is felt to land.
            .opacity(enabled ? (configuration.isPressed ? 0.82 : 1) : 0.45)
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.7), value: configuration.isPressed)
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
        // In the reference a secondary button is a soft grey pill, never an outline.
        default: Theme.raised.opacity(0.8)
        }
    }
}

/// A round icon button face. The plain kind is a white circle floating on a faint shadow, as in the reference;
/// solid is the black send button; quiet has no face at all.
struct RoundIcon: View {
    enum Kind { case surface, solid, quiet, soft }
    let symbol: String
    var kind: Kind = .surface
    var size: CGFloat = 46

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * (kind == .surface ? 0.42 : 0.42), weight: kind == .surface ? .regular : .medium))
            .foregroundStyle(kind == .solid ? Theme.onSolid : kind == .soft ? Theme.muted : Theme.text)
            .frame(width: size, height: size)
            .background {
                switch kind {
                case .surface: Circle().fill(Theme.float).floatShadow().overlay(Circle().strokeBorder(Theme.line.opacity(0.9), lineWidth: 0.75))
                case .solid: Circle().fill(Theme.solid)
                case .soft: Circle().fill(Theme.raised)
                case .quiet: Color.clear
                }
            }
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }
}

extension View {
    /// The faint shadow and hairline under anything that floats above the page.
    func floatShadow() -> some View {
        self.shadow(color: .black.opacity(0.07), radius: 9, y: 2)
            .shadow(color: .black.opacity(0.05), radius: 1, y: 0)
    }
}

/// Small grey heading above a group of rows.
struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text).font(.system(.footnote, weight: .medium)).foregroundStyle(Theme.muted)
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

private struct OnSheetKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// True inside a sheet. A sheet's page is grey, so its cards are white and its fields a step darker.
    var onSheet: Bool {
        get { self[OnSheetKey.self] }
        set { self[OnSheetKey.self] = newValue }
    }
}

private struct CardModifier: ViewModifier {
    let padding: CGFloat
    @Environment(\.onSheet) private var onSheet
    func body(content: Content) -> some View {
        content.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(onSheet ? Theme.card : Theme.surface, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

private struct FieldModifier: ViewModifier {
    /// Inside a card the box takes the page's colour, so it still reads as a box on the card's grey.
    var inCard = false
    @Environment(\.onSheet) private var onSheet
    func body(content: Content) -> some View {
        content.padding(.horizontal, 14).padding(.vertical, 13)
            .background(inCard ? (onSheet ? Theme.sheet : Theme.bg) : (onSheet ? Theme.sheetField : Theme.surface),
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

extension View {
    /// A group of rows or a block of text: a soft fill, no outline, large corners.
    func card(padding: CGFloat = 14) -> some View { modifier(CardModifier(padding: padding)) }

    /// A card inside a conversation (needs your OK, sign-in form): white, hairline, floating a little.
    func chatCard(padding: CGFloat = 16) -> some View {
        self.padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Theme.line))
            .shadow(color: .black.opacity(0.04), radius: 8, y: 2)
    }

    /// A text field in a form: a grey box with no outline.
    func fieldBox(inCard: Bool = false) -> some View { modifier(FieldModifier(inCard: inCard)) }

    /// How every sheet in the app is presented, after the reference's "Create New Bot": a grey page with
    /// large corners, its own round close button and title instead of a navigation bar.
    func sheetStyle() -> some View {
        self.background(Theme.sheet.ignoresSafeArea())
            .environment(\.onSheet, true)
            .presentationBackground(Theme.sheet)
            .presentationCornerRadius(36)
            .presentationDragIndicator(.hidden)
            .tint(Theme.text)
    }
}

/// The top of a sheet: a round close button, then the title beside it.
struct SheetHeader<Trailing: View>: View {
    let title: String
    var back = false
    let close: () -> Void
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            Button(action: close) {
                Image(systemName: back ? "chevron.left" : "xmark").font(.system(size: 15, weight: .medium)).foregroundStyle(Theme.text)
                    .frame(width: 42, height: 42).background(Circle().fill(Theme.float).floatShadow())
            }
            .accessibilityLabel(back ? "Back" : "Close")
            Text(title).font(.system(.callout, weight: .semibold)).foregroundStyle(Theme.text).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            trailing
        }
        .padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 10)
    }
}
extension SheetHeader where Trailing == EmptyView {
    init(title: String, back: Bool = false, close: @escaping () -> Void) { self.init(title: title, back: back, close: close) { EmptyView() } }
}

struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Theme.raised.opacity(0.6) : .clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            // The highlight comes at once and leaves gently, as a row does in iOS's own lists.
            .animation(configuration.isPressed ? nil : .easeOut(duration: 0.25), value: configuration.isPressed)
    }
}

/// For round buttons and other small controls: the face shrinks a little while pressed and springs back.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.9 : 1)
            .opacity(configuration.isPressed ? 0.75 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.65), value: configuration.isPressed)
    }
}

/// Shown while something is being fetched from the Mac: three moving dots and, if it helps, a word. One look
/// for every screen that waits, in place of a bare "Loading…".
struct LoadingNote: View {
    var text = ""
    var body: some View {
        HStack(spacing: 10) {
            WorkingDots()
            if !text.isEmpty { Text(text).font(.small).foregroundStyle(Theme.muted) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text.isEmpty ? "Loading" : text)
    }
}

extension View {
    /// Content that scrolls under the top bar or the message field fades out there instead of being cut off.
    func edgeFade(top: CGFloat = 18, bottom: CGFloat = 18) -> some View {
        mask {
            VStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: top)
                Rectangle().fill(.black)
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: bottom)
            }
        }
    }
}

/// A line at the top of a screen while the Mac cannot be reached. It appears only after the Mac has been out of
/// reach for a few seconds, so opening the app or changing network never flashes it, and it goes by itself when
/// the Mac answers again. It takes the place of an alert: nothing has to be dismissed.
struct ConnectionBanner: View {
    @EnvironmentObject private var model: AppModel
    @State private var shown = false

    var body: some View {
        // A stack, not a Group: with nothing in it a Group is no view at all, and the timer below would never start.
        VStack(spacing: 0) {
            if shown {
                HStack(spacing: 8) {
                    Image(systemName: "wifi.slash").font(.system(size: 12, weight: .semibold))
                    Text("Can't reach your Mac. Trying again…").font(.system(.footnote, weight: .medium)).lineLimit(1)
                }
                .foregroundStyle(Theme.warn)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .background(Theme.warnBg, in: Capsule())
                .padding(.bottom, 8)
                .transition(.move(edge: .top).combined(with: .opacity))
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity)
        .task(id: model.online) {
            if model.online { withAnimation(.snappy(duration: 0.25)) { shown = false }; return }
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled, !model.online { withAnimation(.snappy(duration: 0.3)) { shown = true } }
        }
    }
}

/// A word that appears for a moment at the bottom of the screen ("Copied"), then goes.
struct Toast: Equatable, Identifiable {
    let id = UUID()
    let text: String
    var symbol = "checkmark"
    /// Something that did not work stays long enough to be read.
    var seconds: Double { symbol == "wifi.slash" ? 3.5 : 1.6 }
    static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
}
private struct ToastModifier: ViewModifier {
    @EnvironmentObject private var model: AppModel
    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let toast = model.toast {
                Label(toast.text, systemImage: toast.symbol)
                    .font(.system(.footnote, weight: .semibold)).foregroundStyle(Theme.onSolid)
                    .padding(.horizontal, 16).padding(.vertical, 10)
                    .background(Theme.solid, in: Capsule()).floatShadow()
                    .padding(.bottom, 96)
                    // It rises a little into place and fades where it stands, never sliding across the message field.
                    .transition(.offset(y: 14).combined(with: .opacity))
                    .id(toast.id)
                    .task(id: toast.id) {
                        try? await Task.sleep(for: .seconds(toast.seconds))
                        if !Task.isCancelled, model.toast == toast { withAnimation(.easeIn(duration: 0.2)) { model.toast = nil } }
                    }
                    .accessibilityAddTraits(.isStaticText)
            }
        }
    }
}
extension View {
    /// Where short messages ("Copied", "Not saved…") show: on the whole app, and on each sheet, which covers the app.
    func toasts() -> some View { modifier(ToastModifier()) }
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
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                SectionLabel(title).fixedSize()
                if !note.isEmpty { Text(note).font(.footnote).foregroundStyle(Theme.faint) }
                Spacer(minLength: 0)
            }
            .padding(.leading, 6)
            content
        }
    }
}

/// What a section says when it has nothing to show: an icon and a line, in the card its rows would sit in.
struct EmptyRow: View {
    let symbol: String
    let text: String
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol).font(.system(size: 14, weight: .medium)).foregroundStyle(Theme.faint).frame(width: 20)
            Text(text).font(.small).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
        }
        .card(padding: 16)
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
            Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(Theme.trim)
        }
        .padding(.horizontal, 16).padding(.vertical, 15)
        .contentShape(Rectangle())
    }
}
