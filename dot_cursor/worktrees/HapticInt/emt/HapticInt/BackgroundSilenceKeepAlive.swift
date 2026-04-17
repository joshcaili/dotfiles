//
//  BackgroundSilenceKeepAlive.swift
//  HapticInt
//
//  Keeps the process eligible for background execution under UIBackgroundModes → audio.
//  Uses an inaudible tone (not pure silence) so the system keeps the audio pipeline active.
//

import AVFoundation
import Foundation
import UIKit

/// Plays looping near-silent audio so the app can keep running with the screen locked.
@MainActor
final class BackgroundSilenceKeepAlive {
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var silenceBuffer: AVAudioPCMBuffer?

    private var interruptionObserver: NSObjectProtocol?
    private var backgroundObserver: NSObjectProtocol?
    private var foregroundObserver: NSObjectProtocol?

    func start() throws {
        stop()
        try configureSession()
        try buildAndRunEngine()
        registerObservers()
    }

    private func configureSession() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try session.setPreferredIOBufferDuration(0.005)
        try session.setActive(true, options: [])
    }

    private func buildAndRunEngine() throws {
        let engine = AVAudioEngine()
        let player = AVAudioPlayerNode()

        let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)!
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)

        let frames = AVAudioFrameCount(format.sampleRate * 0.25)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else {
            throw NSError(domain: "BackgroundSilenceKeepAlive", code: -1, userInfo: [NSLocalizedDescriptionKey: "Buffer"])
        }
        buffer.frameLength = frames
        fillInaudibleSine(buffer: buffer, format: format)

        self.engine = engine
        self.player = player
        self.silenceBuffer = buffer

        scheduleSilenceLoop(player: player, buffer: buffer)

        try engine.start()
        player.play()
    }

    /// Pure zeros can be optimized away; a tiny sine keeps the render pipeline alive.
    private func fillInaudibleSine(buffer: AVAudioPCMBuffer, format: AVAudioFormat) {
        let amp: Float = 0.0002
        let freq = 220.0
        let twoPi = 2.0 * Double.pi
        guard let ch0 = buffer.floatChannelData?[0] else { return }
        let ch1 = buffer.floatChannelData?[1]
        let n = Int(buffer.frameLength)
        let sr = format.sampleRate
        for frame in 0..<n {
            let s = Float(sin(twoPi * freq * Double(frame) / sr) * Double(amp))
            ch0[frame] = s
            ch1?[frame] = s
        }
    }

    private func scheduleSilenceLoop(player: AVAudioPlayerNode, buffer: AVAudioPCMBuffer) {
        player.scheduleBuffer(buffer, completionHandler: { [weak self] in
            guard let self else { return }
            Task { @MainActor in
                guard let p = self.player, let b = self.silenceBuffer else { return }
                self.scheduleSilenceLoop(player: p, buffer: b)
            }
        })
    }

    private func registerObservers() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()

        interruptionObserver = center.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: session,
            queue: .main
        ) { [weak self] notification in
            let typeRaw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let optionsRaw = notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
            Task { @MainActor [weak self] in
                self?.handleInterruption(typeRaw: typeRaw, optionsRaw: optionsRaw)
            }
        }

        backgroundObserver = center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.restartAudioIfNeeded()
            }
        }

        foregroundObserver = center.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.restartAudioIfNeeded()
            }
        }
    }

    private func handleInterruption(typeRaw: UInt?, optionsRaw: UInt?) {
        guard let typeRaw,
              let type = AVAudioSession.InterruptionType(rawValue: typeRaw)
        else { return }

        switch type {
        case .began:
            break
        case .ended:
            guard let optionsRaw else {
                restartAudioIfNeeded()
                return
            }
            let options = AVAudioSession.InterruptionOptions(rawValue: optionsRaw)
            if options.contains(.shouldResume) {
                restartAudioIfNeeded()
            }
        @unknown default:
            restartAudioIfNeeded()
        }
    }

    private func restartAudioIfNeeded() {
        guard engine != nil else { return }
        do {
            if engine?.isRunning == false {
                try engine?.start()
            }
            player?.play()
            try AVAudioSession.sharedInstance().setActive(true, options: [])
        } catch {
            try? rebuildEngineFromScratch()
        }
    }

    /// Full rebuild if the engine was torn down by the system.
    private func rebuildEngineFromScratch() throws {
        stopEngineCore()
        try configureSession()
        try buildAndRunEngine()
    }

    private func stopEngineCore() {
        player?.stop()
        engine?.stop()
        engine = nil
        player = nil
        silenceBuffer = nil
    }

    func stop() {
        let center = NotificationCenter.default
        if let interruptionObserver {
            center.removeObserver(interruptionObserver)
        }
        if let backgroundObserver {
            center.removeObserver(backgroundObserver)
        }
        if let foregroundObserver {
            center.removeObserver(foregroundObserver)
        }
        interruptionObserver = nil
        backgroundObserver = nil
        foregroundObserver = nil

        stopEngineCore()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
