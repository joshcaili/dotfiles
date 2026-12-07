//
//  HapticPatternService.swift
//  HapticInt
//
//  Foreground: Core Haptics at maximum allowed parameters when available,
//  plus UIKit rigid/notification pulses for the strongest feel.
//

import CoreHaptics
import UIKit

@MainActor
enum HapticPatternService {
    private static var engine: CHHapticEngine?
    private static var retainedPlayer: CHHapticPatternPlayer?

    private static let notificationPulse = UINotificationFeedbackGenerator()
    private static let rigidPulse = UIImpactFeedbackGenerator(style: .rigid)

    private static func ensureEngine() -> CHHapticEngine? {
        if let engine {
            try? engine.start()
            return engine
        }
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else { return nil }
        do {
            let e = try CHHapticEngine()
            e.isAutoShutdownEnabled = true
            e.resetHandler = {
                Task { @MainActor in
                    Self.engine = nil
                    Self.retainedPlayer = nil
                }
            }
            try e.start()
            engine = e
            return e
        } catch {
            return nil
        }
    }

    /// Strongest practical buzz: Core Haptics continuous at max curve, plus UIKit reinforcement.
    static func playContinuousPulse(intensity: Double, duration: TimeInterval) {
        let dur = min(1.5, max(0.05, duration))
        let normalized = min(1, max(0.15, intensity))
        let floatIntensity = Float(min(1, max(0.2, normalized)))

        notificationPulse.prepare()
        notificationPulse.notificationOccurred(.warning)

        rigidPulse.prepare()
        rigidPulse.impactOccurred(intensity: CGFloat(floatIntensity))

        if let eng = ensureEngine() {
            do {
                let pIntensity = CHHapticEventParameter(parameterID: .hapticIntensity, value: floatIntensity)
                let pSharpness = CHHapticEventParameter(parameterID: .hapticSharpness, value: 1.0)
                let event = CHHapticEvent(
                    eventType: .hapticContinuous,
                    parameters: [pIntensity, pSharpness],
                    relativeTime: 0,
                    duration: dur
                )
                let pattern = try CHHapticPattern(events: [event], parameters: [])
                let player = try eng.makePlayer(with: pattern)
                retainedPlayer = player
                try player.start(atTime: CHHapticTimeImmediate)
                DispatchQueue.main.asyncAfter(deadline: .now() + dur + 0.1) {
                    retainedPlayer = nil
                }
            } catch {
                playUIKitMaxPulse(duration: dur, intensity: CGFloat(floatIntensity))
            }
        } else {
            playUIKitMaxPulse(duration: dur, intensity: CGFloat(floatIntensity))
        }
    }

    private static func playUIKitMaxPulse(duration: TimeInterval, intensity: CGFloat) {
        let spacing = 0.04
        let pulses = max(1, min(40, Int(ceil(duration / spacing))))
        for i in 0..<pulses {
            let delay = spacing * Double(i)
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                rigidPulse.prepare()
                rigidPulse.impactOccurred(intensity: intensity)
            }
        }
    }

    static func playTransientTap(intensity: Double) {
        let normalized = min(1, max(0.15, intensity))
        let floatIntensity = Float(min(1, max(0.3, normalized)))

        notificationPulse.prepare()
        notificationPulse.notificationOccurred(.success)

        rigidPulse.prepare()
        rigidPulse.impactOccurred(intensity: CGFloat(floatIntensity))

        guard let eng = ensureEngine() else { return }
        do {
            let pIntensity = CHHapticEventParameter(parameterID: .hapticIntensity, value: floatIntensity)
            let pSharpness = CHHapticEventParameter(parameterID: .hapticSharpness, value: 1.0)
            let event = CHHapticEvent(
                eventType: .hapticTransient,
                parameters: [pIntensity, pSharpness],
                relativeTime: 0
            )
            let pattern = try CHHapticPattern(events: [event], parameters: [])
            let player = try eng.makePlayer(with: pattern)
            retainedPlayer = player
            try player.start(atTime: CHHapticTimeImmediate)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                retainedPlayer = nil
            }
        } catch {
            // UIKit already fired above.
        }
    }
}
