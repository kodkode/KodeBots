import SwiftUI

extension Color {
    /// "#5f8df0" -> Color
    init(hex: String) {
        var value: UInt64 = 0
        Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&value)
        self.init(red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255, blue: Double(value & 0xff) / 255)
    }
}

/// The same eight Bot shapes as on the Mac, drawn for a unit square.
struct BotShape: Shape {
    let name: String

    func path(in rect: CGRect) -> Path {
        let w = rect.width, h = rect.height
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: rect.minX + x * w, y: rect.minY + y * h) }
        var path = Path()
        switch name {
        case "square":
            path.addRoundedRect(in: rect.insetBy(dx: w * 0.07, dy: h * 0.07), cornerSize: CGSize(width: w * 0.24, height: h * 0.24), style: .continuous)
        case "pill":
            path.addRoundedRect(in: CGRect(x: rect.minX + w * 0.03, y: rect.minY + h * 0.23, width: w * 0.94, height: h * 0.54), cornerSize: CGSize(width: h * 0.27, height: h * 0.27))
        case "blob":
            path.move(to: p(0.52, 0.12))
            path.addCurve(to: p(0.96, 0.50), control1: p(0.78, 0.10), control2: p(0.96, 0.26))
            path.addCurve(to: p(0.50, 0.90), control1: p(0.96, 0.76), control2: p(0.76, 0.90))
            path.addCurve(to: p(0.04, 0.52), control1: p(0.24, 0.90), control2: p(0.04, 0.78))
            path.addCurve(to: p(0.52, 0.12), control1: p(0.04, 0.28), control2: p(0.24, 0.14))
        case "triangle":
            let points = [p(0.50, 0.07), p(0.95, 0.88), p(0.05, 0.88)]
            path.move(to: CGPoint(x: (points[0].x + points[2].x) / 2, y: (points[0].y + points[2].y) / 2))
            for i in 0..<3 { path.addArc(tangent1End: points[i], tangent2End: points[(i + 1) % 3], radius: w * 0.13) }
            path.closeSubpath()
        case "hex":
            let points = (0..<6).map { i -> CGPoint in
                let a = CGFloat(i) * .pi / 3 - .pi / 2
                return p(0.5 + 0.5 * cos(a), 0.5 + 0.5 * sin(a))
            }
            path.move(to: CGPoint(x: (points[5].x + points[0].x) / 2, y: (points[5].y + points[0].y) / 2))
            for i in 0..<6 { path.addArc(tangent1End: points[i], tangent2End: points[(i + 1) % 6], radius: w * 0.14) }
            path.closeSubpath()
        case "cloud":
            path.addEllipse(in: CGRect(x: rect.minX + w * 0.04, y: rect.minY + h * 0.42, width: w * 0.46, height: h * 0.46))
            path.addEllipse(in: CGRect(x: rect.minX + w * 0.20, y: rect.minY + h * 0.14, width: w * 0.50, height: h * 0.50))
            path.addEllipse(in: CGRect(x: rect.minX + w * 0.50, y: rect.minY + h * 0.30, width: w * 0.42, height: h * 0.42))
            path.addEllipse(in: CGRect(x: rect.minX + w * 0.54, y: rect.minY + h * 0.50, width: w * 0.40, height: h * 0.38))
            path.addRect(CGRect(x: rect.minX + w * 0.27, y: rect.minY + h * 0.55, width: w * 0.47, height: h * 0.33))
        case "drop":
            path.move(to: p(0.50, 0.04))
            path.addCurve(to: p(0.90, 0.64), control1: p(0.62, 0.04), control2: p(0.90, 0.40))
            path.addArc(center: p(0.50, 0.64), radius: w * 0.40, startAngle: .degrees(0), endAngle: .degrees(180), clockwise: false)
            path.addCurve(to: p(0.50, 0.04), control1: p(0.10, 0.40), control2: p(0.38, 0.04))
        default:
            path.addEllipse(in: rect.insetBy(dx: w * 0.04, dy: h * 0.04))
        }
        return path
    }

    /// Where the eyes sit, as a fraction of the square.
    var eyes: CGPoint {
        switch name {
        case "pill": return CGPoint(x: 0.62, y: 0.49)
        case "triangle": return CGPoint(x: 0.53, y: 0.63)
        case "cloud": return CGPoint(x: 0.54, y: 0.57)
        case "drop": return CGPoint(x: 0.53, y: 0.62)
        case "blob": return CGPoint(x: 0.59, y: 0.46)
        default: return CGPoint(x: 0.57, y: 0.44)
        }
    }
}

struct AvatarView: View {
    let color: String
    let shape: String
    var size: CGFloat = 36

    var body: some View {
        let s = BotShape(name: shape)
        ZStack {
            s.fill(Color(hex: color))
            HStack(spacing: size * 0.07) {
                Capsule().frame(width: size * 0.09, height: size * 0.21)
                Capsule().frame(width: size * 0.09, height: size * 0.21)
            }
            .foregroundStyle(.white)
            .rotationEffect(.degrees(13))
            .position(x: s.eyes.x * size, y: s.eyes.y * size)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
