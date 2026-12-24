import SwiftUI
import UIKit

/// The product's colours, light and dark. The light theme follows the reference phone app (design/reference):
/// a pure white page, soft grey fills with no outlines, and round white controls that float on a faint shadow.
/// The dark theme follows the Mac's dark screenshots: near-black page, grey bubbles, a lighter grey for your own.
enum Theme {
    static let bg = pair(0xffffff, 0x171717)
    static let side = pair(0xf4f4f4, 0x121212)
    /// Soft fill for grouped rows, fields and quiet pills.
    static let surface = pair(0xf4f4f4, 0x232323)
    static let raised = pair(0xe9e9e9, 0x303030)
    static let line = pair(0xe6e6e6, 0x333333)
    static let text = pair(0x0f0f0f, 0xf0f0f0)
    /// Secondary text. Chosen by measured contrast: at least 4.5:1 on every surface it sits on, in both themes.
    static let muted = pair(0x5c5c5c, 0xb0b0b0)
    /// The quietest text (times, placeholders): still readable, 4.5:1 or better on the page and on groups.
    static let faint = pair(0x6e6e6e, 0x989898)
    /// Not text: rings round a chosen shape, chevrons, hairline marks.
    static let trim = pair(0xb4b4b4, 0x6a6a6a)
    /// Primary pill and send button.
    static let solid = pair(0x0a0a0a, 0xf2f2f2)
    static let onSolid = pair(0xffffff, 0x161616)
    static let bubble = pair(0xf2f2f2, 0x2a2a2a)
    static let bubbleUser = pair(0x0f0f0f, 0x3d3d3d)
    static let onBubbleUser = pair(0xffffff, 0xf5f5f5)
    /// Cards inside a chat: white on the light page, a step up from the page on the dark one.
    static let card = pair(0xffffff, 0x272727)
    /// Round buttons and the message field, which float above the page.
    static let float = pair(0xffffff, 0x2c2c2c)
    /// The page behind a sheet's content (Create New Bot, Settings).
    static let sheet = pair(0xf1f1f1, 0x1b1b1b)
    /// The field inside a sheet, a step darker than the sheet.
    static let sheetField = pair(0xe4e4e4, 0x2e2e2e)
    static let unread = pair(0x5a6fe0, 0x7f97ff)
    /// The dot on a Bot's face while it works: the reference's soft sage green.
    static let working = pair(0x6fa46c, 0x7dbb79)
    static let star = pair(0xf5a524, 0xf5a524)
    static let warn = pair(0x855a00, 0xecbf6a)
    static let warnBg = pair(0xfbf2dc, 0x2f281a)
    static let ok = pair(0x4caf6a, 0x5fc27e)
    static let okBg = pair(0xe6f6ec, 0x1d3325)
    static let danger = pair(0xb3261c, 0xf6918a)
    static let mention = pair(0x1d55b8, 0x8dbaff)

    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: dark) : UIColor(rgb: light) })
    }
}

extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat((rgb >> 16) & 0xff) / 255, green: CGFloat((rgb >> 8) & 0xff) / 255, blue: CGFloat(rgb & 0xff) / 255, alpha: 1)
    }
}

/// The colour your own messages take in a Bot's chat: that Bot's colour. Group chats leave it unset.
private struct MineTint: EnvironmentKey { static let defaultValue: String? = nil }
extension EnvironmentValues {
    var mineTint: String? { get { self[MineTint.self] } set { self[MineTint.self] = newValue } }
}

extension Theme {
    /// Text colour for words on a Bot's colour: white where it reads well enough (contrast 3:1 or more), else near black.
    /// The same rule as the Mac's interface (onColor in web/src/ui.tsx).
    static func on(hex: String) -> Color {
        var value: UInt64 = 0
        guard hex.count == 7, Scanner(string: String(hex.dropFirst())).scanHexInt64(&value) else { return .white }
        func lin(_ c: UInt64) -> Double { let v = Double(c) / 255; return v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        let lum = 0.2126 * lin((value >> 16) & 0xff) + 0.7152 * lin((value >> 8) & 0xff) + 0.0722 * lin(value & 0xff)
        return 1.05 / (lum + 0.05) >= 3 ? .white : Color(hex: "#141414")
    }
    /// A Bot's colour behind running text (your messages): where the words are white, just dark enough for a contrast
    /// of 4.5:1. The same rule as the Mac's interface (behindText in web/src/ui.tsx).
    static func behindText(hex: String) -> Color {
        var value: UInt64 = 0
        guard hex.count == 7, Scanner(string: String(hex.dropFirst())).scanHexInt64(&value) else { return Color(hex: hex) }
        var rgb = [Double((value >> 16) & 0xff), Double((value >> 8) & 0xff), Double(value & 0xff)]
        func onWhite() -> Double {
            let lin = rgb.map { c -> Double in let v = c / 255; return v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
            return 1.05 / (0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2] + 0.05)
        }
        guard onWhite() >= 3 else { return Color(hex: hex) } // the words are dark there
        while onWhite() < 4.5 { rgb = rgb.map { ($0 * 0.98).rounded(.down) } }
        return Color(.sRGB, red: rgb[0] / 255, green: rgb[1] / 255, blue: rgb[2] / 255)
    }
}

extension Theme {
    /// True for a colour so dark it would vanish on the dark page. The same rule as a Bot's face (AvatarView).
    static func inky(hex: String?) -> Bool {
        guard let hex else { return false }
        var value: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        let r = Double((value >> 16) & 0xff), g = Double((value >> 8) & 0xff), b = Double(value & 0xff)
        return 0.299 * r + 0.587 * g + 0.114 * b < 40
    }
}

extension Color {
    /// "#5f8df0" -> Color
    init(hex: String) {
        var value: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        self.init(red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }
}

/// Text sizes. All scale with the person's Dynamic Type setting.
extension Font {
    /// Message text and most reading text.
    static let reading = Font.system(.callout)
    /// Bot and screen names.
    static let name = Font.system(.callout, weight: .medium)
    static let small = Font.system(.subheadline)
    static let tiny = Font.system(.footnote)
    static let mono = Font.system(.caption, design: .monospaced)
}
