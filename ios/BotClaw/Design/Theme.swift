import SwiftUI
import UIKit

/// The product's colours. Same values as the Mac interface (web/src/styles.css), switching with light and dark.
/// The light page is a touch off-white, as in the reference phone app, so white cards read against it.
enum Theme {
    static let bg = pair(0xfbfbf9, 0x1c1c1c)
    static let side = pair(0xf4f4f3, 0x151515)
    static let surface = pair(0xf3f3f2, 0x262626)
    static let raised = pair(0xe9e9e7, 0x2e2e2e)
    static let line = pair(0xe2e2df, 0x313131)
    static let text = pair(0x1c1c1c, 0xececec)
    static let muted = pair(0x6f6f6c, 0x8b8b8b)
    static let faint = pair(0xa3a3a0, 0x5e5e5e)
    /// Primary pill and send button.
    static let solid = pair(0x1c1c1c, 0xf2f2f2)
    static let onSolid = pair(0xffffff, 0x161616)
    static let bubble = pair(0xf0f0ee, 0x2a2a2a)
    static let bubbleUser = pair(0x1c1c1c, 0xececec)
    static let onBubbleUser = pair(0xf5f5f5, 0x1a1a1a)
    /// Cards inside a chat: white on the light page, a step up from the page on the dark one.
    static let card = pair(0xffffff, 0x232323)
    static let warn = pair(0x9a6a00, 0xe6b65c)
    static let warnBg = pair(0xfbf2dc, 0x2f281a)
    static let ok = pair(0x1f7a52, 0x6cc59a)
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
    static let reading = Font.system(.subheadline)
    /// Bot and screen names.
    static let name = Font.system(.callout, weight: .medium)
    static let small = Font.system(.footnote)
    static let tiny = Font.system(.caption)
    static let mono = Font.system(.caption, design: .monospaced)
}
