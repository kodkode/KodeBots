import ActivityKit
import SwiftUI
import WidgetKit

@main
struct KodeBotsWidgets: WidgetBundle {
    var body: some Widget { BotActivityWidget() }
}

/// What a phase reads as, and its sign.
private struct Phase {
    let words: String
    let symbol: String
    let running: Bool
    init(_ state: BotActivityAttributes.ContentState, stale: Bool) {
        switch state.phase {
        case "needs": words = "Needs your OK"; symbol = "hand.raised.fill"; running = false
        case "done": words = "Finished"; symbol = "checkmark.circle.fill"; running = false
        case "problem": words = "Ran into a problem"; symbol = "exclamationmark.triangle.fill"; running = false
        case "stopped": words = "Stopped"; symbol = "stop.circle.fill"; running = false
        default:
            // Nothing heard from the Mac for a while: say so, rather than claim the Bot is still at it.
            words = stale ? "Open KodeBots to see where it is" : "Working"; symbol = stale ? "questionmark.circle" : "ellipsis.circle.fill"; running = !stale
        }
    }
}

/// The Bot's colour and what is drawn on it. A Bot that is black or near it would vanish on the Dynamic Island
/// and the dark Lock Screen, so it is shown white with a dark sign instead.
private func colours(_ hex: String) -> (fill: Color, sign: Color) {
    var text = hex.trimmingCharacters(in: .whitespaces)
    if text.hasPrefix("#") { text.removeFirst() }
    guard text.count == 6, let n = UInt32(text, radix: 16) else { return (.white, .black) }
    let r = Double((n >> 16) & 255) / 255, g = Double((n >> 8) & 255) / 255, b = Double(n & 255) / 255
    let light = 0.2126 * r + 0.7152 * g + 0.0722 * b
    if light < 0.12 { return (.white, .black) }
    return (Color(red: r, green: g, blue: b), light > 0.7 ? .black : .white)
}

/// The Bot's dot with the phase's sign on it.
private struct Dot: View {
    let color: String
    let symbol: String?
    let size: CGFloat
    var body: some View {
        let c = colours(color)
        Circle().fill(c.fill).frame(width: size, height: size)
            .overlay { if let symbol { Image(systemName: symbol).font(.system(size: size * 0.44, weight: .semibold)).foregroundStyle(c.sign) } }
    }
}

struct BotActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: BotActivityAttributes.self) { context in
            let phase = Phase(context.state, stale: context.isStale)
            HStack(spacing: 12) {
                Dot(color: context.attributes.color, symbol: phase.symbol, size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(context.attributes.botName).font(.headline).lineLimit(1)
                    Text(phase.words).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 8)
                if phase.running {
                    Text(Date(timeIntervalSince1970: context.state.since), style: .timer)
                        .font(.system(.title3, design: .rounded).monospacedDigit()).foregroundStyle(.secondary)
                        .multilineTextAlignment(.trailing).frame(maxWidth: 80, alignment: .trailing)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
            .activityBackgroundTint(Color(.systemBackground).opacity(0.85))
            .widgetURL(URL(string: "kodebots://app/v1/chat?id=\(context.attributes.botId)"))
        } dynamicIsland: { context in
            let phase = Phase(context.state, stale: context.isStale)
            return DynamicIsland {
                // One row, as on the Lock Screen: the Bot's dot, its name and the phase, and the clock while it works.
                DynamicIslandExpandedRegion(.bottom) {
                    HStack(spacing: 12) {
                        Dot(color: context.attributes.color, symbol: phase.symbol, size: 34)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(context.attributes.botName).font(.headline).lineLimit(1)
                            Text(phase.words).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        if phase.running {
                            Text(Date(timeIntervalSince1970: context.state.since), style: .timer)
                                .font(.system(.title3, design: .rounded).monospacedDigit()).foregroundStyle(.secondary)
                                .multilineTextAlignment(.trailing).frame(maxWidth: 80, alignment: .trailing)
                        }
                    }
                    .padding(.horizontal, 6).padding(.bottom, 4)
                }
            } compactLeading: {
                Dot(color: context.attributes.color, symbol: nil, size: 18)
            } compactTrailing: {
                Image(systemName: phase.symbol).font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(context.state.phase == "needs" ? .orange : .white)
            } minimal: {
                Image(systemName: phase.symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(colours(context.attributes.color).fill)
            }
            .widgetURL(URL(string: "kodebots://app/v1/chat?id=\(context.attributes.botId)"))
        }
    }
}
