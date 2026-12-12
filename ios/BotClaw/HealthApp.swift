import Foundation
import HealthKit

/// Apple Health for a Bot: reading, never writing. Like the other phone apps it runs only after you approved the
/// request in the chat (for Health, every time), with the phone's own Health permission, while KodeBots is open.
///
/// Each name a Bot may ask for stands for exactly one kind of Health record. iOS never tells an app which kinds
/// you allowed it to read: a kind you turned off looks the same as a kind with no data, and the answer says so.
@MainActor
final class HealthApp {
    static let shared = HealthApp()
    private let store = HKHealthStore()

    private struct Measure { let id: HKQuantityTypeIdentifier; let unit: HKUnit; let sum: Bool; let label: String; let digits: Int }
    private static let beats = HKUnit.count().unitDivided(by: .minute())
    private static let measures: [String: Measure] = [
        "steps": Measure(id: .stepCount, unit: .count(), sum: true, label: "steps", digits: 0),
        "distance": Measure(id: .distanceWalkingRunning, unit: .meterUnit(with: .kilo), sum: true, label: "km walked or run", digits: 2),
        "active_energy": Measure(id: .activeEnergyBurned, unit: .kilocalorie(), sum: true, label: "kcal of active energy", digits: 0),
        "exercise_minutes": Measure(id: .appleExerciseTime, unit: .minute(), sum: true, label: "minutes of exercise", digits: 0),
        "flights": Measure(id: .flightsClimbed, unit: .count(), sum: true, label: "flights climbed", digits: 0),
        "heart_rate": Measure(id: .heartRate, unit: beats, sum: false, label: "beats a minute", digits: 0),
        "resting_heart_rate": Measure(id: .restingHeartRate, unit: beats, sum: false, label: "beats a minute at rest", digits: 0),
        "hrv": Measure(id: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), sum: false, label: "ms of heart rate variability", digits: 0),
        "weight": Measure(id: .bodyMass, unit: .gramUnit(with: .kilo), sum: false, label: "kg", digits: 1),
    ]
    /// In the order the answer lists them.
    private static let order = ["steps", "distance", "active_energy", "exercise_minutes", "flights", "heart_rate", "resting_heart_rate", "hrv", "sleep", "workouts", "weight"]

    private static var readable: Set<HKObjectType> {
        var all: Set<HKObjectType> = [HKCategoryType(.sleepAnalysis), HKObjectType.workoutType()]
        for m in measures.values { all.insert(HKQuantityType(m.id)) }
        return all
    }

    // MARK: Permission

    func access() async -> PhoneAccess {
        guard HKHealthStore.isHealthDataAvailable() else { return .denied }
        let status = try? await store.statusForAuthorizationRequest(toShare: [], read: Self.readable)
        // "Unnecessary" means the question was already put; what was answered is not for the app to know.
        return status == .unnecessary ? .allowed : .notAsked
    }

    func allow() async -> PhoneAccess {
        guard HKHealthStore.isHealthDataAvailable() else { return .denied }
        try? await store.requestAuthorization(toShare: [], read: Self.readable)
        return await access()
    }

    // MARK: Reading

    func read(_ a: PhoneAsk.Args) async throws -> String {
        guard HKHealthStore.isHealthDataAvailable() else { throw PhoneFailure(text: "Health data is not available on this device.") }
        let asked = Set(a.what ?? [])
        let kinds = Self.order.filter { asked.contains($0) }
        guard !kinds.isEmpty else { throw PhoneFailure(text: "Say which kinds of Health data to read.") }
        let calendar = Calendar.current
        let now = Date()
        var end = now
        if let to = PhoneApps.date(a.to) { end = to.dayOnly ? (calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: to.date)) ?? to.date) : to.date }
        end = min(end, now)
        var start = calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: end.addingTimeInterval(-1))) ?? end
        if let from = PhoneApps.date(a.from) { start = calendar.startOfDay(for: from.date) }
        guard start < end else { throw PhoneFailure(text: "The range ends before it starts (or lies in the future).") }
        if let earliest = calendar.date(byAdding: .day, value: -92, to: end), start < earliest {
            throw PhoneFailure(text: "That is more than 92 days in one call. Ask for a shorter range, or for several ranges one after another.")
        }
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX"); day.dateFormat = "yyyy-MM-dd"
        var out = ["Apple Health, \(day.string(from: start)) to \(day.string(from: end.addingTimeInterval(-1))), by day in the phone's time zone."]
        var empty: [String] = []
        for kind in kinds {
            let rows: [String]
            if let measure = Self.measures[kind] { rows = try await daily(measure, from: start, to: end, day: day) }
            else if kind == "sleep" { rows = try await sleep(from: start, to: end, day: day) }
            else { rows = try await workouts(from: start, to: end, day: day) }
            let title = kind.replacingOccurrences(of: "_", with: " ")
            if rows.isEmpty { empty.append(title) } else { out.append("\(title):\n" + rows.joined(separator: "\n")) }
        }
        if !empty.isEmpty {
            out.append("Nothing came back for: \(empty.joined(separator: ", ")). Either there is no such data in this range, or reading it is turned off for KodeBots, or only the last 30 days are shared with it (Health app › profile picture › Apps › KodeBots). The phone does not say which.")
        }
        return out.joined(separator: "\n\n")
    }

    private static func number(_ value: Double, _ digits: Int) -> String {
        let f = NumberFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.numberStyle = .decimal; f.usesGroupingSeparator = false
        f.minimumFractionDigits = 0; f.maximumFractionDigits = digits
        return f.string(from: NSNumber(value: value)) ?? "\(value)"
    }
    private static func length(_ seconds: Double) -> String {
        let minutes = Int((seconds / 60).rounded())
        return minutes >= 60 ? "\(minutes / 60) h \(minutes % 60) min" : "\(minutes) min"
    }

    /// One line a day: the day's total, or its average with the lowest and highest.
    private func daily(_ m: Measure, from: Date, to: Date, day: DateFormatter) async throws -> [String] {
        let type = HKQuantityType(m.id)
        let query = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: type, predicate: HKQuery.predicateForSamples(withStart: from, end: to)),
            options: m.sum ? .cumulativeSum : [.discreteAverage, .discreteMin, .discreteMax],
            anchorDate: from, intervalComponents: DateComponents(day: 1))
        let found = try await query.result(for: store)
        var rows: [String] = []
        found.enumerateStatistics(from: from, to: to.addingTimeInterval(-1)) { s, _ in
            if m.sum {
                guard let total = s.sumQuantity()?.doubleValue(for: m.unit) else { return }
                rows.append("\(day.string(from: s.startDate)): \(Self.number(total, m.digits)) \(m.label)")
            } else {
                guard let average = s.averageQuantity()?.doubleValue(for: m.unit) else { return }
                var line = "\(day.string(from: s.startDate)): \(Self.number(average, m.digits)) \(m.label) on average"
                if let low = s.minimumQuantity()?.doubleValue(for: m.unit), let high = s.maximumQuantity()?.doubleValue(for: m.unit), high > low {
                    line += " (lowest \(Self.number(low, m.digits)), highest \(Self.number(high, m.digits)))"
                }
                rows.append(line)
            }
        }
        return rows
    }

    /// One line a night, named by the day you woke up. A watch and a phone can both record the same night, so the
    /// time asleep is the stretch covered by any of them, not their sum.
    private func sleep(from: Date, to: Date, day: DateFormatter) async throws -> [String] {
        let calendar = Calendar.current
        // A night that ends on the first day began the evening before.
        let early = from.addingTimeInterval(-12 * 3600)
        let query = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: HKQuery.predicateForSamples(withStart: early, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate)])
        let samples = try await query.result(for: store)
        struct Night { var asleep: [(Date, Date)] = []; var stages: [String: Double] = [:]; var awake = 0.0 }
        var nights: [Date: Night] = [:]
        for s in samples {
            // Evening sleep belongs to the next morning: a night is the 24 hours that end at 6 pm.
            let key = calendar.startOfDay(for: s.endDate.addingTimeInterval(6 * 3600))
            guard key >= from, key < to else { continue }
            let seconds = s.endDate.timeIntervalSince(s.startDate)
            var night = nights[key] ?? Night()
            switch HKCategoryValueSleepAnalysis(rawValue: s.value) {
            case .asleepCore?: night.asleep.append((s.startDate, s.endDate)); night.stages["core", default: 0] += seconds
            case .asleepDeep?: night.asleep.append((s.startDate, s.endDate)); night.stages["deep", default: 0] += seconds
            case .asleepREM?: night.asleep.append((s.startDate, s.endDate)); night.stages["REM", default: 0] += seconds
            case .asleepUnspecified?: night.asleep.append((s.startDate, s.endDate))
            case .awake?: night.awake += seconds
            default: break   // "in bed" alone is not sleep
            }
            nights[key] = night
        }
        return nights.keys.sorted().compactMap { key in
            guard let night = nights[key], !night.asleep.isEmpty else { return nil }
            var total = 0.0, until = Date.distantPast
            for (start, end) in night.asleep.sorted(by: { $0.0 < $1.0 }) where end > until {
                total += end.timeIntervalSince(max(start, until)); until = end
            }
            var line = "\(day.string(from: key)): \(Self.length(total)) asleep"
            let stages = ["core", "deep", "REM"].compactMap { name in night.stages[name].map { "\(name) \(Self.length($0))" } }
            var detail = stages
            if night.awake >= 60 { detail.append("awake \(Self.length(night.awake))") }
            if !detail.isEmpty { line += " (\(detail.joined(separator: ", ")))" }
            if let first = night.asleep.map(\.0).min(), let last = night.asleep.map(\.1).max() {
                let clock = DateFormatter()
                clock.locale = Locale(identifier: "en_US_POSIX"); clock.dateFormat = "HH:mm"
                line += ", from \(clock.string(from: first)) to \(clock.string(from: last))"
            }
            return line
        }
    }

    private func workouts(from: Date, to: Date, day: DateFormatter) async throws -> [String] {
        let query = HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate)], limit: 200)
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US_POSIX"); clock.dateFormat = "HH:mm"
        return try await query.result(for: store).map { w in
            var parts = ["\(day.string(from: w.startDate)) \(clock.string(from: w.startDate)): \(Self.name(w.workoutActivityType))", Self.length(w.duration)]
            let km = [HKQuantityTypeIdentifier.distanceWalkingRunning, .distanceCycling, .distanceSwimming]
                .compactMap { w.statistics(for: HKQuantityType($0))?.sumQuantity()?.doubleValue(for: .meterUnit(with: .kilo)) }.first { $0 > 0 }
            if let km { parts.append("\(Self.number(km, 2)) km") }
            if let kcal = w.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie()), kcal > 0 {
                parts.append("\(Self.number(kcal, 0)) kcal")
            }
            return parts.joined(separator: ", ")
        }
    }

    private static func name(_ type: HKWorkoutActivityType) -> String {
        switch type {
        case .running: return "Running"
        case .walking: return "Walking"
        case .hiking: return "Hiking"
        case .cycling: return "Cycling"
        case .swimming: return "Swimming"
        case .yoga: return "Yoga"
        case .pilates: return "Pilates"
        case .functionalStrengthTraining, .traditionalStrengthTraining: return "Strength training"
        case .highIntensityIntervalTraining: return "Interval training"
        case .coreTraining: return "Core training"
        case .elliptical: return "Elliptical"
        case .rowing: return "Rowing"
        case .stairClimbing, .stairs: return "Stairs"
        case .dance, .cardioDance, .socialDance: return "Dance"
        case .tennis: return "Tennis"
        case .soccer: return "Football (soccer)"
        case .basketball: return "Basketball"
        case .golf: return "Golf"
        case .mindAndBody: return "Mind and body"
        case .cooldown: return "Cooldown"
        case .mixedCardio: return "Mixed cardio"
        case .crossTraining: return "Cross training"
        default: return "Workout"
        }
    }
}
