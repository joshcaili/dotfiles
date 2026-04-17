//
//  TimerManager.swift
//  HapticInt
//
//  Ported from Posture Watch App — interval haptics with steady or random gaps.
//

import Dispatch
import Observation
import UIKit
import UserNotifications

@Observable
@MainActor
final class TimerManager {
    enum Mode: Hashable {
        case consistent
        case random
    }

    enum SessionPhase {
        case idle
        case running
        case paused
    }

    /// 1–15 hours
    static let durationRange: ClosedRange<Double> = 3600...54_000

    private static let timerQueue = DispatchQueue(label: "posture.HapticInt.intervalTimer", qos: .userInitiated)

    var phase: SessionPhase = .idle
    var mode: Mode = .consistent
    var intervalSeconds: Double = 10
    /// Editable text for random min/max seconds (parsed on start / resume).
    var randomMinSecondsText = "1"
    var randomMaxSecondsText = "10"
    var durationSeconds: Double = 3600

    /// 0.15 (light) … 1.0 (strong). Used for interval pulses and tap cues.
    var hapticStrength: Double = 1.0 {
        didSet {
            let c = min(1, max(0.15, hapticStrength))
            if hapticStrength != c {
                hapticStrength = c
            } else {
                UserDefaults.standard.set(hapticStrength, forKey: Self.hapticStrengthKey)
            }
        }
    }

    /// How long each interval buzz runs (seconds).
    var hapticDurationSeconds: Double = 0.25 {
        didSet {
            let c = min(1.5, max(0.05, hapticDurationSeconds))
            if hapticDurationSeconds != c {
                hapticDurationSeconds = c
            } else {
                UserDefaults.standard.set(hapticDurationSeconds, forKey: Self.hapticDurationKey)
            }
        }
    }

    private(set) var timeRemainingLabel = ""

    /// `Timer` on the main RunLoop is throttled when the screen locks; use GCD instead.
    private var vibrationWorkItem: DispatchWorkItem?
    private var remainingSource: DispatchSourceTimer?

    private var endTime: Date?
    private var remainingWhenPaused: TimeInterval = 0
    private var pendingBackgroundCueRequestIDs: [String] = []
    private var nextBackgroundCueSequence = 0
    private var nextBackgroundCueDate: Date?

    private static let backgroundCueWindowCount = 32

    /// Silent audio loop so iOS keeps the app running in background (see `UIBackgroundModes` → audio).
    private let silenceKeepAlive = BackgroundSilenceKeepAlive()

    private static let hapticStrengthKey = "intervalHapticStrength"
    private static let hapticDurationKey = "intervalHapticDurationSeconds"

    var durationLabel: String {
        "Run \(formatHoursMinutes(durationSeconds)) (1–15 h)"
    }

    init() {
        if let s = UserDefaults.standard.object(forKey: Self.hapticStrengthKey) as? Double {
            hapticStrength = min(1, max(0.15, s))
        }
        if let d = UserDefaults.standard.object(forKey: Self.hapticDurationKey) as? Double {
            hapticDurationSeconds = min(1.5, max(0.05, d))
        }
    }

    /// Plays one interval-style pulse using current strength and length (for the Test button).
    func previewIntervalHaptic() {
        playIntervalCue()
    }

    func clampDuration() {
        durationSeconds = min(max(durationSeconds, Self.durationRange.lowerBound), Self.durationRange.upperBound)
    }

    private func parsedRandomBounds() -> (min: Double, max: Double) {
        let rawMin = Int(randomMinSecondsText.filter(\.isNumber)) ?? 1
        let rawMax = Int(randomMaxSecondsText.filter(\.isNumber)) ?? 10
        let minV = min(3600, max(1, rawMin))
        let maxV = min(3600, max(1, rawMax))
        let low = Double(min(minV, maxV))
        let high = Double(max(minV, maxV))
        return (low, high)
    }

    func start() {
        requestNotificationPermissionIfNeeded()
        clampDuration()
        if mode == .random {
            let (lo, hi) = parsedRandomBounds()
            randomMinSecondsText = "\(Int(lo))"
            randomMaxSecondsText = "\(Int(hi))"
        }

        phase = .running
        let total = durationSeconds
        endTime = Date().addingTimeInterval(total)
        remainingWhenPaused = 0
        updateRemainingLabel()

        UIApplication.shared.isIdleTimerDisabled = true
        startBackgroundAudio()
        playStartCue()
        resetBackgroundCueSchedule()

        scheduleNextVibration()
        startRemainingRefreshTimer()
    }

    func pause() {
        guard phase == .running, let end = endTime else { return }
        remainingWhenPaused = max(0, end.timeIntervalSinceNow)
        phase = .paused
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelPendingBackgroundCues()
        nextBackgroundCueDate = nil
        endTime = nil
        UIApplication.shared.isIdleTimerDisabled = false
        stopBackgroundAudio()
        timeRemainingLabel = "Paused · \(formatHoursMinutes(remainingWhenPaused)) left"
    }

    func resume() {
        requestNotificationPermissionIfNeeded()
        guard phase == .paused else { return }
        clampDuration()
        if mode == .random {
            let (lo, hi) = parsedRandomBounds()
            randomMinSecondsText = "\(Int(lo))"
            randomMaxSecondsText = "\(Int(hi))"
        }

        phase = .running
        endTime = Date().addingTimeInterval(remainingWhenPaused)
        remainingWhenPaused = 0
        updateRemainingLabel()

        UIApplication.shared.isIdleTimerDisabled = true
        startBackgroundAudio()
        playStartCue()
        resetBackgroundCueSchedule()
        scheduleNextVibration()
        startRemainingRefreshTimer()
    }

    func stop() {
        phase = .idle
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelPendingBackgroundCues()
        nextBackgroundCueDate = nil
        endTime = nil
        remainingWhenPaused = 0
        timeRemainingLabel = ""
        UIApplication.shared.isIdleTimerDisabled = false
        stopBackgroundAudio()
    }

    private func startBackgroundAudio() {
        do {
            try silenceKeepAlive.start()
        } catch {
            // Foreground-only until audio session succeeds.
        }
    }

    private func stopBackgroundAudio() {
        silenceKeepAlive.stop()
    }

    private func requestNotificationPermissionIfNeeded() {
        Task { @MainActor in
            let center = UNUserNotificationCenter.current()
            let settings = await center.notificationSettings()
            if settings.authorizationStatus == .notDetermined {
                _ = try? await center.requestAuthorization(options: [.alert, .badge, .sound])
            }
        }
    }

    /// Alarmy-style lock-screen behavior: keep a rolling queue of one-shot notifications
    /// scheduled at absolute timestamps, instead of scheduling only when each interval fires.
    private func topUpBackgroundCueNotifications() {
        guard phase == .running, let endTime else { return }
        let center = UNUserNotificationCenter.current()
        if nextBackgroundCueDate == nil {
            nextBackgroundCueDate = Date()
        }

        while pendingBackgroundCueRequestIDs.count < Self.backgroundCueWindowCount {
            guard let seed = nextBackgroundCueDate else { break }
            let delay = nextCueDelay()
            let fireAt = seed.addingTimeInterval(delay)
            guard fireAt < endTime else { break }

            let id = "interval-cue-\(nextBackgroundCueSequence)"
            nextBackgroundCueSequence += 1

            let content = UNMutableNotificationContent()
            content.title = "Interval"
            content.body = "Posture reminder"
            content.sound = .default
            if #available(iOS 15.0, *) {
                content.interruptionLevel = .timeSensitive
                content.relevanceScore = 1.0
            }

            let comps = Calendar.current.dateComponents(
                [.year, .month, .day, .hour, .minute, .second, .nanosecond],
                from: fireAt
            )
            let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
            let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
            center.add(request)

            pendingBackgroundCueRequestIDs.append(id)
            nextBackgroundCueDate = fireAt
        }
    }

    private func cancelPendingBackgroundCues() {
        guard !pendingBackgroundCueRequestIDs.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: pendingBackgroundCueRequestIDs)
        center.removeDeliveredNotifications(withIdentifiers: pendingBackgroundCueRequestIDs)
        pendingBackgroundCueRequestIDs.removeAll()
    }

    private func resetBackgroundCueSchedule() {
        cancelPendingBackgroundCues()
        nextBackgroundCueDate = Date()
        topUpBackgroundCueNotifications()
    }

    private func nextCueDelay() -> TimeInterval {
        switch mode {
        case .consistent:
            return intervalSeconds
        case .random:
            let (low, high) = parsedRandomBounds()
            return Double.random(in: low...high)
        }
    }

    private func cancelVibrationWorkItem() {
        vibrationWorkItem?.cancel()
        vibrationWorkItem = nil
    }

    private func cancelRemainingSource() {
        remainingSource?.cancel()
        remainingSource = nil
    }

    private func startRemainingRefreshTimer() {
        cancelRemainingSource()
        let source = DispatchSource.makeTimerSource(queue: Self.timerQueue)
        source.schedule(deadline: .now() + 1, repeating: .seconds(1), leeway: .milliseconds(200))
        source.setEventHandler { [weak self] in
            DispatchQueue.main.async {
                self?.updateRemainingLabel()
            }
        }
        source.resume()
        remainingSource = source
    }

    private func updateRemainingLabel() {
        guard phase == .running, let end = endTime else {
            if phase == .paused {
                timeRemainingLabel = "Paused · \(formatHoursMinutes(remainingWhenPaused)) left"
            }
            return
        }
        let left = max(0, end.timeIntervalSinceNow)
        if left <= 0 {
            timeRemainingLabel = "Done"
            return
        }
        timeRemainingLabel = "Left: \(formatHoursMinutes(left))"
    }

    private func scheduleNextVibration() {
        guard phase == .running, let endTime else {
            if phase == .running { stop() }
            return
        }
        let timeLeft = endTime.timeIntervalSinceNow
        guard timeLeft > 0 else {
            playStopCue()
            stop()
            return
        }

        let delay: TimeInterval
        switch mode {
        case .consistent:
            delay = intervalSeconds
        case .random:
            let (low, high) = parsedRandomBounds()
            delay = Double.random(in: low...high)
        }

        let actualDelay = min(delay, timeLeft)

        cancelVibrationWorkItem()
        let item = DispatchWorkItem { [weak self] in
            DispatchQueue.main.async {
                self?.vibrateAndContinue()
            }
        }
        vibrationWorkItem = item
        Self.timerQueue.asyncAfter(deadline: .now() + actualDelay, execute: item)
    }

    private func vibrateAndContinue() {
        guard phase == .running else { return }
        playIntervalCue()
        if !pendingBackgroundCueRequestIDs.isEmpty {
            pendingBackgroundCueRequestIDs.removeFirst()
        }
        topUpBackgroundCueNotifications()
        scheduleNextVibration()
    }

    /// Foreground only: iOS does not reliably permit custom/background haptics when the app is not active.
    private func playIntervalCue() {
        if UIApplication.shared.applicationState == .active {
            HapticPatternService.playContinuousPulse(intensity: hapticStrength, duration: hapticDurationSeconds)
        }
    }

    private func playStartCue() {
        if UIApplication.shared.applicationState == .active {
            HapticPatternService.playTransientTap(intensity: hapticStrength * 0.9)
        }
    }

    private func playStopCue() {
        if UIApplication.shared.applicationState == .active {
            HapticPatternService.playTransientTap(intensity: min(1, hapticStrength * 0.75))
        }
    }

    private func formatHoursMinutes(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded())
        let h = total / 3600
        let m = (total % 3600) / 60
        if h > 0 && m > 0 {
            return "\(h) h \(m) m"
        }
        if h > 0 {
            return "\(h) h"
        }
        return "\(m) m"
    }
}
