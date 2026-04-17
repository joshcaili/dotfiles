//
//  TimerManager.swift
//  HapticInt
//
//  Ported from Posture Watch App — interval haptics with steady or random gaps.
//

import AudioToolbox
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

    /// iOS caps pending local notifications at 64; reserve a few for other use.
    private static let maxScheduledNotifications = 60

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
    private var notificationRefillSource: DispatchSourceTimer?

    private var endTime: Date?
    private var remainingWhenPaused: TimeInterval = 0

    /// Tracks all notification IDs we've scheduled so we can cancel/clean them.
    private var scheduledNotificationIDs: [String] = []
    private var nextNotificationSequence = 0
    /// The furthest future timestamp we've already scheduled a notification for.
    private var lastScheduledNotificationDate: Date?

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
        HapticPatternService.playContinuousPulse(intensity: hapticStrength, duration: hapticDurationSeconds)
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

    // MARK: - Session lifecycle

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

        scheduleNextVibration()
        startRemainingRefreshTimer()
        preScheduleNotificationBatch()
        startNotificationRefillTimer()
    }

    func pause() {
        guard phase == .running, let end = endTime else { return }
        remainingWhenPaused = max(0, end.timeIntervalSinceNow)
        phase = .paused
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelNotificationRefillTimer()
        cancelAllScheduledNotifications()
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
        scheduleNextVibration()
        startRemainingRefreshTimer()
        preScheduleNotificationBatch()
        startNotificationRefillTimer()
    }

    func stop() {
        phase = .idle
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelNotificationRefillTimer()
        cancelAllScheduledNotifications()
        endTime = nil
        remainingWhenPaused = 0
        timeRemainingLabel = ""
        UIApplication.shared.isIdleTimerDisabled = false
        stopBackgroundAudio()
    }

    // MARK: - Background audio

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

    // MARK: - Notification permission

    private func requestNotificationPermissionIfNeeded() {
        Task { @MainActor in
            let center = UNUserNotificationCenter.current()
            let settings = await center.notificationSettings()
            if settings.authorizationStatus == .notDetermined {
                _ = try? await center.requestAuthorization(options: [.alert, .badge, .sound])
            }
        }
    }

    // MARK: - Pre-scheduled notification batch (Alarmy-style)

    /// Schedule up to `maxScheduledNotifications` one-shot notifications at exact future timestamps.
    private func preScheduleNotificationBatch() {
        guard phase == .running, let endTime else { return }
        let center = UNUserNotificationCenter.current()
        let now = Date()
        var cursor = lastScheduledNotificationDate ?? now
        let slotsAvailable = Self.maxScheduledNotifications - scheduledNotificationIDs.count

        guard slotsAvailable > 0 else { return }

        for _ in 0..<slotsAvailable {
            let gap: TimeInterval
            switch mode {
            case .consistent:
                gap = intervalSeconds
            case .random:
                let (low, high) = parsedRandomBounds()
                gap = Double.random(in: low...high)
            }

            let fireDate = cursor.addingTimeInterval(gap)
            guard fireDate < endTime else { break }

            let id = "interval-cue-\(nextNotificationSequence)"
            nextNotificationSequence += 1

            let content = UNMutableNotificationContent()
            content.title = "Interval"
            content.body = "Posture reminder"
            content.sound = .default
            if #available(iOS 15.0, *) {
                content.interruptionLevel = .timeSensitive
                content.relevanceScore = 1.0
            }

            let delay = max(1, fireDate.timeIntervalSince(now))
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
            let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
            center.add(request)

            scheduledNotificationIDs.append(id)
            cursor = fireDate
        }

        lastScheduledNotificationDate = cursor
    }

    /// Periodically refill the notification queue so there are always future cues scheduled.
    private func startNotificationRefillTimer() {
        cancelNotificationRefillTimer()
        let source = DispatchSource.makeTimerSource(queue: Self.timerQueue)
        let refillInterval: TimeInterval
        switch mode {
        case .consistent:
            refillInterval = max(10, intervalSeconds * Double(Self.maxScheduledNotifications) * 0.4)
        case .random:
            let (low, high) = parsedRandomBounds()
            let avg = (low + high) / 2
            refillInterval = max(10, avg * Double(Self.maxScheduledNotifications) * 0.4)
        }
        source.schedule(deadline: .now() + refillInterval, repeating: refillInterval, leeway: .seconds(2))
        source.setEventHandler { [weak self] in
            DispatchQueue.main.async {
                self?.refillNotifications()
            }
        }
        source.resume()
        notificationRefillSource = source
    }

    private func refillNotifications() {
        guard phase == .running else { return }
        pruneDeliveredNotifications()
        preScheduleNotificationBatch()
    }

    /// Remove IDs of notifications that have already fired so we free slots.
    private func pruneDeliveredNotifications() {
        guard let lastScheduled = lastScheduledNotificationDate else { return }
        let now = Date()
        // We can't query delivered count cheaply; estimate by time.
        // Remove IDs for notifications whose fire time is in the past.
        // Since we schedule them in order, remove from the front.
        var pruneCount = 0
        // Each notification was scheduled at cursor increments from session start.
        // Simplification: just keep the last `maxScheduledNotifications` and drop the rest.
        if scheduledNotificationIDs.count > Self.maxScheduledNotifications / 2 {
            let overflow = scheduledNotificationIDs.count - Self.maxScheduledNotifications / 2
            let old = Array(scheduledNotificationIDs.prefix(overflow))
            scheduledNotificationIDs.removeFirst(overflow)
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: old)
        }
    }

    private func cancelNotificationRefillTimer() {
        notificationRefillSource?.cancel()
        notificationRefillSource = nil
    }

    private func cancelAllScheduledNotifications() {
        guard !scheduledNotificationIDs.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: scheduledNotificationIDs)
        center.removeDeliveredNotifications(withIdentifiers: scheduledNotificationIDs)
        scheduledNotificationIDs.removeAll()
        lastScheduledNotificationDate = nil
        nextNotificationSequence = 0
    }

    // MARK: - In-app vibration timer (foreground haptics)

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
        scheduleNextVibration()
    }

    // MARK: - Cue playback

    /// Active: Core Haptics. Background: notifications are already pre-scheduled; also try system vibrate.
    private func playIntervalCue() {
        if UIApplication.shared.applicationState == .active {
            HapticPatternService.playContinuousPulse(intensity: hapticStrength, duration: hapticDurationSeconds)
        } else {
            AudioServicesPlaySystemSound(SystemSoundID(kSystemSoundID_Vibrate))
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
