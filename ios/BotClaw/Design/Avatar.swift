import SwiftUI

/// The eight Bot shapes, from the same path data the Mac uses (web/src/ui.tsx), in a 100×100 box.
/// Keeping the data identical is what makes a Bot look the same on both.
enum BotShapes {
    private static let data: [String: (d: String, eye: CGPoint)] = [
        "circle": ("M50 4A46 46 0 1 1 50 96A46 46 0 1 1 50 4Z", CGPoint(x: 57, y: 43)),
        "blob": ("M52 12c26-2 44 14 44 38 0 26-20 40-46 40C24 90 4 78 4 52 4 28 24 14 52 12Z", CGPoint(x: 59, y: 46)),
        "square": ("M30 7h40c15 0 23 8 23 23v40c0 15-8 23-23 23H30C15 93 7 85 7 70V30C7 15 15 7 30 7Z", CGPoint(x: 57, y: 43)),
        "pill": ("M30 23h40a27 27 0 0 1 0 54H30a27 27 0 0 1 0-54Z", CGPoint(x: 62, y: 49)),
        "triangle": ("M50 9c5 0 8 3 11 8l31 54c6 10 0 19-11 19H19C8 90 2 81 8 71l31-54c3-5 6-8 11-8Z", CGPoint(x: 53, y: 63)),
        "hex": ("M58 7.500 86 23.700a16 16 0 0 1 8 13.900v24.800a16 16 0 0 1-8 13.900L58 92.500a16 16 0 0 1-16 0L14 76.300a16 16 0 0 1-8-13.900V37.600a16 16 0 0 1 8-13.900L42 7.500a16 16 0 0 1 16 0Z", CGPoint(x: 56, y: 45)),
        "cloud": ("M27 86a21 21 0 0 1-9-40 25 25 0 0 1 45-17 21 21 0 0 1 24 22 18 18 0 0 1-9 35Z", CGPoint(x: 54, y: 57)),
        "drop": ("M50 4c6 0 10 5 16 14 12 17 24 30 24 46a40 40 0 0 1-80 0c0-16 12-29 24-46C40 9 44 4 50 4Z", CGPoint(x: 53, y: 62)),
    ]
    private static let parsed: [String: Path] = data.mapValues { SVGPath.parse($0.d) }

    static func outline(_ name: String) -> Path { parsed[name] ?? parsed["circle"]! }
    static func eye(_ name: String) -> CGPoint { (data[name] ?? data["circle"]!).eye }

    /// Two rounded bars, tilted 13 degrees, centred on the shape's eye point.
    static func eyes(_ name: String) -> Path {
        var bars = Path()
        bars.addRoundedRect(in: CGRect(x: -12, y: -10.5, width: 9, height: 21), cornerSize: CGSize(width: 4.5, height: 4.5))
        bars.addRoundedRect(in: CGRect(x: 4, y: -10.5, width: 9, height: 21), cornerSize: CGSize(width: 4.5, height: 4.5))
        let at = eye(name)
        return bars.applying(CGAffineTransform(translationX: at.x, y: at.y).rotated(by: 13 * .pi / 180))
    }
}

/// A Bot shape's outline, scaled to whatever frame it is given.
struct BotShape: Shape {
    let name: String
    func path(in rect: CGRect) -> Path {
        BotShapes.outline(name).applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: rect.width / 100, y: rect.height / 100))
    }
}

private struct BotEyes: Shape {
    let name: String
    func path(in rect: CGRect) -> Path {
        BotShapes.eyes(name).applying(CGAffineTransform(translationX: rect.minX, y: rect.minY).scaledBy(x: rect.width / 100, y: rect.height / 100))
    }
}

struct AvatarView: View {
    let color: String
    let shape: String
    var size: CGFloat = 36
    /// A picture chosen for the Bot. It fills the Bot's shape in place of the face, as on the Mac.
    var picture: UIImage? = nil
    /// False for the plain shapes in the shape picker.
    var eyes = true
    @Environment(\.colorScheme) private var scheme

    /// A black Bot would vanish on the dark page, so there it is drawn white with dark eyes.
    private var flipped: Bool {
        guard scheme == .dark else { return false }
        var value: UInt64 = 0
        Scanner(string: color.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        let r = Double((value >> 16) & 0xff), g = Double((value >> 8) & 0xff), b = Double(value & 0xff)
        return 0.299 * r + 0.587 * g + 0.114 * b < 40
    }

    var body: some View {
        ZStack {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFill().frame(width: size, height: size).clipShape(BotShape(name: shape))
            } else {
                BotShape(name: shape).fill(flipped ? Color(hex: "#f2f2f2") : Color(hex: color))
                if eyes { BotEyes(name: shape).fill(flipped ? Color(hex: "#111111") : .white) }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A Bot's face wherever it appears: its picture if it has one, else its coloured shape.
struct BotAvatar: View {
    @EnvironmentObject private var model: AppModel
    let bot: Bot
    var size: CGFloat = 36

    var body: some View {
        AvatarView(color: bot.color, shape: bot.shape, size: size, picture: model.pictures[AppModel.pictureKey(bot)])
            .task(id: AppModel.pictureKey(bot)) { await model.loadPicture(bot) }
    }
}

/// Just enough of SVG's path language for the shapes above: M L H V C A Z, absolute and relative.
enum SVGPath {
    static func parse(_ d: String) -> Path {
        var path = Path()
        let chars = Array(d)
        var i = 0
        var current = CGPoint.zero, start = CGPoint.zero
        var command: Character = " "

        func skip() { while i < chars.count, chars[i] == " " || chars[i] == "," { i += 1 } }
        func number() -> CGFloat? {
            skip()
            var text = ""
            if i < chars.count, chars[i] == "-" || chars[i] == "+" { text.append(chars[i]); i += 1 }
            var dot = false
            while i < chars.count {
                let c = chars[i]
                if c.isNumber { text.append(c); i += 1 }
                else if c == ".", !dot { dot = true; text.append(c); i += 1 }
                else { break }
            }
            return Double(text).map { CGFloat($0) }
        }
        // Arc flags are single digits and may be written without a space after them.
        func flag() -> Bool? {
            skip()
            guard i < chars.count, chars[i] == "0" || chars[i] == "1" else { return nil }
            defer { i += 1 }
            return chars[i] == "1"
        }

        while true {
            skip()
            guard i < chars.count else { break }
            if chars[i].isLetter {
                command = chars[i]; i += 1
                if command == "Z" || command == "z" { path.closeSubpath(); current = start; continue }
            }
            let relative = command.isLowercase
            let origin = relative ? current : .zero
            switch String(command).uppercased() {
            case "M":
                guard let x = number(), let y = number() else { return path }
                current = CGPoint(x: origin.x + x, y: origin.y + y); start = current
                path.move(to: current)
                command = relative ? "l" : "L"   // further pairs after a move are lines
            case "L":
                guard let x = number(), let y = number() else { return path }
                current = CGPoint(x: origin.x + x, y: origin.y + y)
                path.addLine(to: current)
            case "H":
                guard let x = number() else { return path }
                current = CGPoint(x: origin.x + x, y: current.y)
                path.addLine(to: current)
            case "V":
                guard let y = number() else { return path }
                current = CGPoint(x: current.x, y: origin.y + y)
                path.addLine(to: current)
            case "C":
                guard let x1 = number(), let y1 = number(), let x2 = number(), let y2 = number(), let x = number(), let y = number() else { return path }
                let end = CGPoint(x: origin.x + x, y: origin.y + y)
                path.addCurve(to: end, control1: CGPoint(x: origin.x + x1, y: origin.y + y1), control2: CGPoint(x: origin.x + x2, y: origin.y + y2))
                current = end
            case "A":
                guard let rx = number(), let ry = number(), let rotation = number(), let large = flag(), let sweep = flag(), let x = number(), let y = number() else { return path }
                let end = CGPoint(x: origin.x + x, y: origin.y + y)
                arc(&path, from: current, to: end, rx: rx, ry: ry, rotation: rotation, large: large, sweep: sweep)
                current = end
            default:
                return path
            }
        }
        return path
    }

    /// An SVG elliptical arc as cubic curves (the endpoint-to-centre conversion from the SVG specification).
    private static func arc(_ path: inout Path, from p0: CGPoint, to p1: CGPoint, rx: CGFloat, ry: CGFloat, rotation: CGFloat, large: Bool, sweep: Bool) {
        guard rx != 0, ry != 0, p0 != p1 else { path.addLine(to: p1); return }
        var rx = abs(rx), ry = abs(ry)
        let phi = rotation * .pi / 180, cosPhi = cos(phi), sinPhi = sin(phi)
        let dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2
        let x1 = cosPhi * dx + sinPhi * dy, y1 = -sinPhi * dx + cosPhi * dy
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
        if lambda > 1 { rx *= sqrt(lambda); ry *= sqrt(lambda) }
        let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
        let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1
        var factor = denominator == 0 ? 0 : sqrt(max(0, numerator / denominator))
        if large == sweep { factor = -factor }
        let cx1 = factor * (rx * y1 / ry), cy1 = factor * -(ry * x1 / rx)
        let cx = cosPhi * cx1 - sinPhi * cy1 + (p0.x + p1.x) / 2
        let cy = sinPhi * cx1 + cosPhi * cy1 + (p0.y + p1.y) / 2
        let theta = atan2((y1 - cy1) / ry, (x1 - cx1) / rx)
        var delta = atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - theta
        if sweep, delta < 0 { delta += 2 * .pi } else if !sweep, delta > 0 { delta -= 2 * .pi }

        let segments = max(1, Int(ceil(abs(delta) / (.pi / 2) - 0.0001)))
        let step = delta / CGFloat(segments)
        let k = 4.0 / 3.0 * tan(step / 4)
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: cx + cosPhi * rx * x - sinPhi * ry * y, y: cy + sinPhi * rx * x + cosPhi * ry * y)
        }
        var a = theta
        for _ in 0..<segments {
            let b = a + step
            path.addCurve(to: point(cos(b), sin(b)),
                          control1: point(cos(a) - k * sin(a), sin(a) + k * cos(a)),
                          control2: point(cos(b) + k * sin(b), sin(b) - k * cos(b)))
            a = b
        }
    }
}
