//
//  TimerManager.swift
//  HapticInt
//
//  Ported from Posture Watch App — interval haptics with steady or random gaps.
//
//  Lock screen (Alarmy-style): pre-schedule one-shot calendar notifications at exact
//  wall-clock times while backgrounded — not a loose timeInterval trigger per tick.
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

    /// Pending local notifications for lock-screen cues (prefix `lock-cue-`).
    private static let maxPendingLockNotifications = 45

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

    private var pendingLockNotificationIDs: [String] = []
    private var nextLockNotificationSequence = 0

    /// Wall-clock anchor for steady-mode calendar scheduling (first cue at anchor + firstCueOffset).
    private var sessionAnchorStart: Date?
    private var firstCueOffset: TimeInterval = 0
    /// Last wall-clock date we enqueued for steady lock-screen notifications (for rolling replenish).
    private var lastSteadyLockFireScheduled: Date?

    /// Only touched on the main actor; `deinit` reads this for cleanup (nonisolated).
    nonisolated(unsafe) private var lifecycleObservers: [NSObjectProtocol] = []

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
        registerLifecycleObservers()
    }

    deinit {
        let tokens = lifecycleObservers
        lifecycleObservers = []
        for token in tokens {
            NotificationCenter.default.removeObserver(token)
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

        sessionAnchorStart = Date()
        let timeLeftAtStart = endTime!.timeIntervalSinceNow
        firstCueOffset = min(intervalSeconds, timeLeftAtStart)

        updateRemainingLabel()

        UIApplication.shared.isIdleTimerDisabled = true
        startBackgroundAudio()
        playStartCue()

        if UIApplication.shared.applicationState != .active {
            rebuildSteadyLockScreenNotificationQueue()
        } else {
            cancelLockScreenNotificationQueue()
        }

        scheduleNextVibration()
        startRemainingRefreshTimer()
    }

    func pause() {
        guard phase == .running, let end = endTime else { return }
        remainingWhenPaused = max(0, end.timeIntervalSinceNow)
        phase = .paused
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelLockScreenNotificationQueue()
        sessionAnchorStart = nil
        lastSteadyLockFireScheduled = nil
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

        sessionAnchorStart = Date()
        firstCueOffset = min(intervalSeconds, endTime!.timeIntervalSinceNow)

        updateRemainingLabel()

        UIApplication.shared.isIdleTimerDisabled = true
        startBackgroundAudio()
        playStartCue()

        if UIApplication.shared.applicationState != .active {
            rebuildSteadyLockScreenNotificationQueue()
        } else {
            cancelLockScreenNotificationQueue()
        }

        scheduleNextVibration()
        startRemainingRefreshTimer()
    }

    func stop() {
        phase = .idle
        cancelVibrationWorkItem()
        cancelRemainingSource()
        cancelLockScreenNotificationQueue()
        sessionAnchorStart = nil
        lastSteadyLockFireScheduled = nil
        endTime = nil
        remainingWhenPaused = 0
        timeRemainingLabel = ""
        UIApplication.shared.isIdleTimerDisabled = false
        stopBackgroundAudio()
    }

    private func registerLifecycleObservers() {
        let nc = NotificationCenter.default
        lifecycleObservers.append(nc.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.onDidEnterBackground()
            }
        })
        lifecycleObservers.append(nc.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.onWillEnterForeground()
            }
        })
    }

    private func onDidEnterBackground() {
        guard phase == .running else { return }
        rebuildSteadyLockScreenNotificationQueue()
    }

    private func onWillEnterForeground() {
        cancelLockScreenNotificationQueue()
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

    // MARK: - Lock-screen notification queue (steady mode)

    private func rebuildSteadyLockScreenNotificationQueue() {
        guard phase == .running,
              mode == .consistent,
              let end = endTime,
              let anchor = sessionAnchorStart
        else { return }

        cancelLockScreenNotificationQueue()
        lastSteadyLockFireScheduled = nil

        let now = Date()
        guard end > now else { return }

        var fire = anchor.addingTimeInterval(firstCueOffset)
        while fire < now.addingTimeInterval(0.05) {
            fire = fire.addingTimeInterval(intervalSeconds)
            if fire > end.addingTimeInterval(1) { return }
        }

        let center = UNUserNotificationCenter.current()
        var count = 0
        while fire <= end && count < Self.maxPendingLockNotifications {
            let id = lockCueIdentifier()
            scheduleCalendarLockCue(center: center, id: id, fireDate: fire)
            pendingLockNotificationIDs.append(id)
            lastSteadyLockFireScheduled = fire
            count += 1
            fire = fire.addingTimeInterval(intervalSeconds)
        }
    }

    private func lockCueIdentifier() -> String {
        let id = "lock-cue-\(nextLockNotificationSequence)"
        nextLockNotificationSequence += 1
        return id
    }

    private func scheduleCalendarLockCue(center: UNUserNotificationCenter, id: String, fireDate: Date) {
        let content = UNMutableNotificationContent()
        content.title = "Interval"
        content.body = "Posture reminder"
        content.sound = .default
        if #available(iOS 15.0, *) {
            content.interruptionLevel = .timeSensitive
            content.relevanceScore = 1.0
        }

        let cal = Calendar.current
        let comps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: fireDate)
        let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
        let request = UNNotificationRequest(identifier: id, content: content, trigger: trigger)
        center.add(request)
    }

    /// Random mode: one-shot at an absolute wall time shortly after this fire (GCD aligned).
    private func scheduleRandomLockCueCalendar() {
        let center = UNUserNotificationCenter.current()
        let id = lockCueIdentifier()
        let fireDate = Date().addingTimeInterval(0.15)
        scheduleCalendarLockCue(center: center, id: id, fireDate: fireDate)
        pendingLockNotificationIDs.append(id)
        if pendingLockNotificationIDs.count > Self.maxPendingLockNotifications {
            let overflow = pendingLockNotificationIDs.count - Self.maxPendingLockNotifications
            let removed = Array(pendingLockNotificationIDs.prefix(overflow))
            pendingLockNotificationIDs.removeFirst(overflow)
            center.removePendingNotificationRequests(withIdentifiers: removed)
        }
        AudioServicesPlaySystemSound(SystemSoundID(kSystemSoundID_Vibrate))
    }

    private func cancelLockScreenNotificationQueue() {
        guard !pendingLockNotificationIDs.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: pendingLockNotificationIDs)
        center.removeDeliveredNotifications(withIdentifiers: pendingLockNotificationIDs)
        pendingLockNotificationIDs.removeAll()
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
        if phase == .running, mode == .consistent, UIApplication.shared.applicationState != .active {
            replenishSteadyQueueIfRunningLow()
        }
        scheduleNextVibration()
    }

    /// Top up pre-scheduled steady notifications (rolling window) without cancelling undelivered ones.
    private func replenishSteadyQueueIfRunningLow() {
        guard phase == .running,
              mode == .consistent,
              let end = endTime,
              let last = lastSteadyLockFireScheduled,
              pendingLockNotificationIDs.count < 25
        else { return }

        let center = UNUserNotificationCenter.current()
        var fire = last.addingTimeInterval(intervalSeconds)
        var count = pendingLockNotificationIDs.count
        while fire <= end && count < Self.maxPendingLockNotifications {
            let id = lockCueIdentifier()
            scheduleCalendarLockCue(center: center, id: id, fireDate: fire)
            pendingLockNotificationIDs.append(id)
            lastSteadyLockFireScheduled = fire
            count += 1
            fire = fire.addingTimeInterval(intervalSeconds)
        }
    }

    private func playIntervalCue() {
        if UIApplication.shared.applicationState == .active {
            HapticPatternService.playContinuousPulse(intensity: hapticStrength, duration: hapticDurationSeconds)
        } else {
            switch mode {
            case .consistent:
                // Alarmy-style: wall-clock `UNCalendarNotificationTrigger` cues only when not active.
                break
            case .random:
                scheduleRandomLockCueCalendar()
            }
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
