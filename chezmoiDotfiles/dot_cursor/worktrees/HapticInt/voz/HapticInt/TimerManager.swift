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
    var randomMinSecondsText = "1"
    var randomMaxSecondsText = "10"
    var durationSeconds: Double = 3600

    var hapticStrength: Double = 1.0 {
        didSet {
            let c = min(1, max(0.15, hapticStrength))
            if hapticStrength != c { hapticStrength = c }
            else { UserDefaults.standard.set(hapticStrength, forKey: Self.hapticStrengthKey) }
        }
    }

    var hapticDurationSeconds: Double = 0.25 {
        didSet {
            let c = min(1.5, max(0.05, hapticDurationSeconds))
            if hapticDurationSeconds != c { hapticDurationSeconds = c }
            else { UserDefaults.standard.set(hapticDurationSeconds, forKey: Self.hapticDurationKey) }
        }
    }

    private(set) var timeRemainingLabel = ""

    private var vibrationWorkItem: DispatchWorkItem?
    private var remainingSource: DispatchSourceTimer?
    private var endTime: Date?
    private var remainingWhenPaused: TimeInterval = 0

    /// IDs of notifications pre-scheduled for lock-screen cues.
    private var pendingCueIDs: [String] = []
    private var cueSequence = 0

    private let silenceKeepAlive = BackgroundSilenceKeepAlive()

    private var backgroundObserver: NSObjectProtocol?
    private var foregroundObserver: NSObjectProtocol?

    private static let hapticStrengthKey  = "intervalHapticStrength"
    private static let hapticDurationKey  = "intervalHapticDurationSeconds"
    /// Max pending notifications iOS allows per app.
    private static let maxPendingCues = 60

    var durationLabel: String { "Run \(formatHoursMinutes(durationSeconds)) (1–15 h)" }

    init() {
        if let s = UserDefaults.standard.object(forKey: Self.hapticStrengthKey) as? Double {
            hapticStrength = min(1, max(0.15, s))
        }
        if let d = UserDefaults.standard.object(forKey: Self.hapticDurationKey) as? Double {
            hapticDurationSeconds = min(1.5, max(0.05, d))
        }
        registerLifecycleObservers()
    }

    deinit {
        if let o = backgroundObserver { NotificationCenter.default.removeObserver(o) }
        if let o = foregroundObserver  { NotificationCenter.default.removeObserver(o) }
    }

    func previewIntervalHaptic() {
        HapticPatternService.playContinuousPulse(intensity: hapticStrength, duration: hapticDurationSeconds)
    }

    func clampDuration() {
        durationSeconds = min(max(durationSeconds, Self.durationRange.lowerBound), Self.durationRange.upperBound)
    }

    // MARK: - Session control

    func start() {
        requestNotificationPermissionIfNeeded()
        clampDuration()
        normaliseRandomBounds()

        phase = .running
        endTime = Date().addingTimeInterval(durationSeconds)
        remainingWhenPaused = 0
        updateRemainingLabel()

        UIApplication.shared.isIdleTimerDisabled = true
        startBackgroundAudio()
        HapticPatternService.playTransientTap(intensity: hapticStrength * 0.9)

        scheduleNextInAppVibration()
        startRemainingRefreshTimer()
        // Pre-schedule lock-screen cues for when the app may be backgrounded.
        scheduleAllUpcomingCueNotifications()
    }

    func pause() {
        guard phase == .running, let end = endTime else { return }
        remainingWhenPaused = max(0, end.timeIntervalSinceNow)
        phase = .paused
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelAllPendingCues()
        endTime = nil
        UIApplication.shared.isIdleTimerDisabled = false
        stopBackgroundAudio()
        timeRemainingLabel = "Paused · \(formatHoursMinutes(remainingWhenPaused)) left"
    }

    func resume() {
        requestNotificationPermissionIfNeeded()
        guard phase == .paused else { return }
        clampDuration()
        normaliseRandomBounds()

        phase = .running
        endTime = Date().addingTimeInterval(remainingWhenPaused)
        remainingWhenPaused = 0
        updateRemainingLabel()

        UIApplication.shared.isIdleTimerDisabled = true
        startBackgroundAudio()
        HapticPatternService.playTransientTap(intensity: hapticStrength * 0.9)
        scheduleNextInAppVibration()
        startRemainingRefreshTimer()
        scheduleAllUpcomingCueNotifications()
    }

    func stop() {
        phase = .idle
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelAllPendingCues()
        endTime = nil
        remainingWhenPaused = 0
        timeRemainingLabel = ""
        UIApplication.shared.isIdleTimerDisabled = false
        stopBackgroundAudio()
    }

    // MARK: - Alarmy-style: pre-schedule all upcoming cue notifications at exact timestamps

    /// Cancels existing pending cues, then pre-schedules up to `maxPendingCues` one-shot
    /// notifications at the exact future fire dates. The system holds these even if the app
    /// is suspended, so lock-screen delivery stays on interval.
    private func scheduleAllUpcomingCueNotifications() {
        guard phase == .running, let endTime else { return }

        cancelAllPendingCues()

        let center = UNUserNotificationCenter.current()
        let now = Date()
        var nextFire = now
        var count = 0

        while count < Self.maxPendingCues {
            let gap: TimeInterval
            switch mode {
            case .consistent:
                gap = intervalSeconds
            case .random:
                let (lo, hi) = parsedRandomBounds()
                gap = Double.random(in: lo...hi)
            }

            nextFire = nextFire.addingTimeInterval(gap)
            let secondsFromNow = nextFire.timeIntervalSince(now)

            guard nextFire <= endTime, secondsFromNow > 0 else { break }

            let id = "hapticint-cue-\(cueSequence)"
            cueSequence += 1

            let content = UNMutableNotificationContent()
            content.title = "Interval"
            content.body = "Cue"
            content.sound = .default
            if #available(iOS 15.0, *) {
                content.interruptionLevel = .timeSensitive
                content.relevanceScore = 1.0
            }

            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: secondsFromNow, repeats: false)
            let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
            center.add(request, withCompletionHandler: nil)

            pendingCueIDs.append(id)
            count += 1
        }
    }

    private func cancelAllPendingCues() {
        guard !pendingCueIDs.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: pendingCueIDs)
        center.removeDeliveredNotifications(withIdentifiers: pendingCueIDs)
        pendingCueIDs.removeAll()
    }

    // MARK: - In-app haptic scheduling (foreground)

    private func scheduleNextInAppVibration() {
        guard phase == .running, let endTime else {
            if phase == .running { stop() }
            return
        }
        let timeLeft = endTime.timeIntervalSinceNow
        guard timeLeft > 0 else {
            HapticPatternService.playTransientTap(intensity: min(1, hapticStrength * 0.75))
            stop()
            return
        }

        let delay: TimeInterval
        switch mode {
        case .consistent:
            delay = intervalSeconds
        case .random:
            let (lo, hi) = parsedRandomBounds()
            delay = Double.random(in: lo...hi)
        }
        let actualDelay = min(delay, timeLeft)

        cancelVibrationWorkItem()
        let item = DispatchWorkItem { [weak self] in
            DispatchQueue.main.async { self?.fireInAppVibration() }
        }
        vibrationWorkItem = item
        Self.timerQueue.asyncAfter(deadline: .now() + actualDelay, execute: item)
    }

    private func fireInAppVibration() {
        guard phase == .running else { return }
        HapticPatternService.playContinuousPulse(intensity: hapticStrength, duration: hapticDurationSeconds)
        scheduleNextInAppVibration()
    }

    // MARK: - App lifecycle observers

    private func registerLifecycleObservers() {
        let center = NotificationCenter.default

        backgroundObserver = center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                // Replenish the pre-scheduled notification queue whenever the app is backgrounded.
                guard let self, self.phase == .running else { return }
                self.scheduleAllUpcomingCueNotifications()
            }
        }

        foregroundObserver = center.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                // Cancel stale lock-screen notifications; in-app haptics take over.
                guard let self, self.phase == .running else { return }
                self.cancelAllPendingCues()
            }
        }
    }

    // MARK: - Background audio

    private func startBackgroundAudio() {
        do { try silenceKeepAlive.start() } catch {}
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

    // MARK: - Countdown label

    private func startRemainingRefreshTimer() {
        cancelRemainingSource()
        let source = DispatchSource.makeTimerSource(queue: Self.timerQueue)
        source.schedule(deadline: .now() + 1, repeating: .seconds(1), leeway: .milliseconds(200))
        source.setEventHandler { [weak self] in
            DispatchQueue.main.async { self?.updateRemainingLabel() }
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
        timeRemainingLabel = left <= 0 ? "Done" : "Left: \(formatHoursMinutes(left))"
    }

    // MARK: - Helpers

    private func cancelVibrationWorkItem() {
        vibrationWorkItem?.cancel()
        vibrationWorkItem = nil
    }

    private func cancelRemainingSource() {
        remainingSource?.cancel()
        remainingSource = nil
    }

    private func normaliseRandomBounds() {
        guard mode == .random else { return }
        let (lo, hi) = parsedRandomBounds()
        randomMinSecondsText = "\(Int(lo))"
        randomMaxSecondsText = "\(Int(hi))"
    }

    private func parsedRandomBounds() -> (min: Double, max: Double) {
        let rawMin = Int(randomMinSecondsText.filter(\.isNumber)) ?? 1
        let rawMax = Int(randomMaxSecondsText.filter(\.isNumber)) ?? 10
        let minV = min(3600, max(1, rawMin))
        let maxV = min(3600, max(1, rawMax))
        return (Double(min(minV, maxV)), Double(max(minV, maxV)))
    }

    private func formatHoursMinutes(_ seconds: TimeInterval) -> String {
        let total = Int(seconds.rounded())
        let h = total / 3600
        let m = (total % 3600) / 60
        if h > 0 && m > 0 { return "\(h) h \(m) m" }
        if h > 0 { return "\(h) h" }
        return "\(m) m"
    }
}
