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
    static let line = pair(0xe9e9e9, 0x2e2e2e)
    static let text = pair(0x0f0f0f, 0xececec)
    static let muted = pair(0x8a8a8a, 0x8e8e8e)
    static let faint = pair(0xb8b8b8, 0x5e5e5e)
    /// Primary pill and send button.
    static let solid = pair(0x0a0a0a, 0xf2f2f2)
    static let onSolid = pair(0xffffff, 0x161616)
    static let bubble = pair(0xf2f2f2, 0x2a2a2a)
    static let bubbleUser = pair(0x0f0f0f, 0x3d3d3d)
    static let onBubbleUser = pair(0xffffff, 0xf5f5f5)
    /// Cards inside a chat: white on the light page, a step up from the page on the dark one.
    static let card = pair(0xffffff, 0x222222)
    /// Round buttons and the message field, which float above the page.
    static let float = pair(0xffffff, 0x2a2a2a)
    /// The page behind a sheet's content (Create New Bot, Settings).
    static let sheet = pair(0xf1f1f1, 0x1d1d1d)
    /// The field inside a sheet, a step darker than the sheet.
    static let sheetField = pair(0xe4e4e4, 0x2c2c2c)
    static let unread = pair(0x5a6fe0, 0x7f97ff)
    /// The dot on a Bot's face while it works: the reference's soft sage green.
    static let working = pair(0x6fa46c, 0x7dbb79)
    static let star = pair(0xf5a524, 0xf5a524)
    static let warn = pair(0x9a6a00, 0xe6b65c)
    static let warnBg = pair(0xfbf2dc, 0x2f281a)
    static let ok = pair(0x4caf6a, 0x5fc27e)
    static let okBg = pair(0xe6f6ec, 0x1d3325)
    static let danger = pair(0xc0352b, 0xf07f76)
    static let mention = pair(0x2563c9, 0x7fb0ff)

    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: dark) : UIColor(rgb: light) })
    }
}

extension UIColor {
    convenience init(rgb: UInt32) {
        self.init(red: CGFloat((rgb >> 16) & 0xff) / 255, green: CGFloat((rgb >> 8) & 0xff) / 255, blue: CGFloat(rgb & 0xff) / 255, alpha: 1)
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
    static let small = Font.system(.footnote)
    static let tiny = Font.system(.caption)
    static let mono = Font.system(.caption, design: .monospaced)
}
