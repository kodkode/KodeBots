import ActivityKit
import AlarmKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct KodeBotsWidgets: WidgetBundle {
    var body: some Widget {
        BotActivityWidget()
        DictationActivityWidget()
        if #available(iOS 26.0, *) { BotAlarmWidget() }
    }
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

/// A timer or alarm a Bot set (iOS 26 and later): its countdown on the Lock Screen and in the Dynamic Island, with
/// Cancel. The ringing itself is drawn by iOS.
@available(iOS 26.0, *)
struct BotAlarmWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<BotAlarmInfo>.self) { context in
            HStack(spacing: 12) {
                Image(systemName: context.attributes.metadata?.what == "alarm" ? "alarm.fill" : "timer")
                    .font(.system(size: 17, weight: .semibold)).foregroundStyle(.black)
                    .frame(width: 34, height: 34).background(Circle().fill(.orange))
                VStack(alignment: .leading, spacing: 2) {
                    Text(context.attributes.metadata?.label ?? "Timer").font(.headline).lineLimit(1)
                    AlarmWords(state: context.state).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                AlarmClock(state: context.state).font(.title2.monospacedDigit().weight(.medium))
                if case .countdown = context.state.mode {
                    Button(intent: CancelBotAlarm(alarmID: context.state.alarmID.uuidString)) { Text("Cancel").font(.subheadline.weight(.semibold)) }
                        .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(.secondary)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 14)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { Image(systemName: "timer").foregroundStyle(.orange).padding(.leading, 4) }
                DynamicIslandExpandedRegion(.center) { Text(context.attributes.metadata?.label ?? "Timer").font(.headline).lineLimit(1) }
                DynamicIslandExpandedRegion(.trailing) { AlarmClock(state: context.state).font(.title3.monospacedDigit()).padding(.trailing, 4) }
                DynamicIslandExpandedRegion(.bottom) {
                    if case .countdown = context.state.mode {
                        Button(intent: CancelBotAlarm(alarmID: context.state.alarmID.uuidString)) { Text("Cancel").frame(maxWidth: .infinity) }
                            .buttonStyle(.bordered).buttonBorderShape(.capsule).tint(.secondary)
                    }
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(.orange)
            } compactTrailing: {
                AlarmClock(state: context.state).font(.caption.monospacedDigit()).frame(maxWidth: 48)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(.orange)
            }
        }
    }
}

/// The time left, counting down by itself; nothing once it rings.
@available(iOS 26.0, *)
private struct AlarmClock: View {
    let state: AlarmPresentationState
    var body: some View {
        if case .countdown(let c) = state.mode { Text(timerInterval: Date.now...max(c.fireDate, Date.now), countsDown: true).multilineTextAlignment(.trailing) }
    }
}
@available(iOS 26.0, *)
private struct AlarmWords: View {
    let state: AlarmPresentationState
    var body: some View {
        switch state.mode {
        case .countdown: Text("Counting down")
        case .paused: Text("Paused")
        case .alert: Text("Ringing")
        @unknown default: Text("")
        }
    }
}


/// A round button on a Live Activity.
private struct RoundSign: View {
    let symbol: String
    let fill: Color
    var size: CGFloat = 44
    var body: some View {
        Image(systemName: symbol).font(.system(size: size * 0.4, weight: .semibold)).foregroundStyle(.white)
            .frame(width: size, height: size).background(fill, in: Circle())
    }
}

// MARK: Dictation from Siri

private struct DictationWords {
    let title: String
    let symbol: String
    let live: Bool
    init(_ state: DictationActivityAttributes.ContentState, stale: Bool) {
        switch state.phase {
        case "ready": title = "Ready to send"; symbol = "text.bubble.fill"; live = true
        case "sending": title = "Sending"; symbol = "arrow.up.circle.fill"; live = false
        case "sent": title = "Sent"; symbol = "checkmark.circle.fill"; live = false
        case "cancelled": title = "Cancelled"; symbol = "xmark.circle.fill"; live = false
        case "problem": title = "Not sent"; symbol = "exclamationmark.triangle.fill"; live = false
        default: title = stale ? "Stopped listening" : "Listening"; symbol = "mic.fill"; live = !stale
        }
    }
}

/// Dictation that Siri or a shortcut started: who it is for, what was heard so far, and buttons to cancel or send.
struct DictationActivityWidget: Widget {
    private func card(_ context: ActivityViewContext<DictationActivityAttributes>) -> some View {
        let words = DictationWords(context.state, stale: context.isStale)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Dot(color: context.attributes.color, symbol: words.symbol, size: 36)
                VStack(alignment: .leading, spacing: 1) {
                    Text(words.title).font(.headline).foregroundStyle(.white)
                    Text("To \(context.attributes.botName)").font(.subheadline).foregroundStyle(.white.opacity(0.6)).lineLimit(1)
                }
                Spacer(minLength: 8)
                if words.live {
                    Button(intent: CancelDictationIntent()) { RoundSign(symbol: "xmark", fill: Color.white.opacity(0.2), size: 40) }
                        .buttonStyle(.plain).accessibilityLabel("Cancel")
                    Button(intent: SendDictationIntent()) { RoundSign(symbol: "arrow.up", fill: Color(red: 0.19, green: 0.49, blue: 0.96), size: 40) }
                        .buttonStyle(.plain).accessibilityLabel("Send")
                }
            }
            if !context.state.heard.isEmpty {
                Text(context.state.heard).font(.subheadline).foregroundStyle(.white.opacity(0.85)).lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if words.live {
                Text("Say what you want to tell \(context.attributes.botName).").font(.subheadline).foregroundStyle(.white.opacity(0.5))
            }
        }
    }

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: DictationActivityAttributes.self) { context in
            card(context)
                .padding(.horizontal, 16).padding(.vertical, 14)
                .activityBackgroundTint(Color.black.opacity(0.82)).activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let words = DictationWords(context.state, stale: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.bottom) { card(context).padding(.horizontal, 6).padding(.bottom, 4) }
            } compactLeading: {
                Dot(color: context.attributes.color, symbol: nil, size: 18)
            } compactTrailing: {
                Image(systemName: words.symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(words.live ? .red : .white)
            } minimal: {
                Image(systemName: words.symbol).font(.system(size: 12, weight: .semibold)).foregroundStyle(words.live ? .red : .white)
            }
        }
    }
}
