//
//  ContentView.swift
//  HapticInt
//
//  Ported from Posture Watch App ContentView.swift
//

import SwiftUI
import UIKit

struct ContentView: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var timerManager = TimerManager()

    var body: some View {
        @Bindable var timerManager = timerManager
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ModeSection(timerManager: timerManager)
                    if timerManager.mode == .consistent {
                        SteadyIntervalSection(timerManager: timerManager)
                    } else {
                        RandomGapSection(timerManager: timerManager)
                    }
                    DurationSection(timerManager: timerManager)
                    HapticFeedbackSection(timerManager: timerManager)
                    SessionControlsSection(timerManager: timerManager)
                    if timerManager.phase != .idle {
                        SessionStatusRow(timerManager: timerManager)
                    }
                    footerNote
                }
                .padding()
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("Interval")
            .navigationBarTitleDisplayMode(.large)
        }
        .onChange(of: scenePhase) { _, newValue in
            timerManager.handleScenePhaseChange(newValue)
        }
    }

    private var footerNote: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(
                "Foreground uses strong custom haptics. When the app leaves the screen, it switches to a pre-scheduled queue of exact notification timestamps so lock-screen cues track the same cadence as closely as iOS allows."
            )
            .font(.footnote)
            .foregroundStyle(.secondary)
            Link("Open HapticInt in Settings", destination: URL(string: UIApplication.openSettingsURLString)!)
                .font(.footnote)
        }
    }
}

// MARK: - Subviews (need @Bindable for Slider / TextField bindings)

private struct ModeSection: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Mode")
                .font(.caption)
                .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                Button("Steady") {
                    timerManager.mode = .consistent
                    timerManager.clampDuration()
                }
                .frame(maxWidth: .infinity)
                .buttonStyle(.bordered)
                .tint(timerManager.mode == .consistent ? .green : .secondary)
                .disabled(timerManager.phase != .idle)

                Button("Random") {
                    timerManager.mode = .random
                    timerManager.clampDuration()
                }
                .frame(maxWidth: .infinity)
                .buttonStyle(.bordered)
                .tint(timerManager.mode == .random ? .green : .secondary)
                .disabled(timerManager.phase != .idle)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(cardBackground)
    }

    private var cardBackground: some View {
        RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(Color(.secondarySystemGroupedBackground))
    }
}

private struct SteadyIntervalSection: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Every \(Int(timerManager.intervalSeconds)) s")
                .font(.headline)
            Slider(value: $timerManager.intervalSeconds, in: 1...60, step: 1)
                .disabled(timerManager.phase != .idle)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
    }
}

private struct RandomGapSection: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Random gap (seconds)")
                .font(.headline)
            HStack(spacing: 12) {
                TextField("Min", text: $timerManager.randomMinSecondsText)
                    .multilineTextAlignment(.center)
                    .keyboardType(.numberPad)
                    .textFieldStyle(.roundedBorder)
                    .disabled(timerManager.phase != .idle)
                Text("–")
                TextField("Max", text: $timerManager.randomMaxSecondsText)
                    .multilineTextAlignment(.center)
                    .keyboardType(.numberPad)
                    .textFieldStyle(.roundedBorder)
                    .disabled(timerManager.phase != .idle)
            }
            .font(.body)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
    }
}

private struct DurationSection: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(timerManager.durationLabel)
                .font(.caption)
                .foregroundStyle(.secondary)
            Slider(
                value: $timerManager.durationSeconds,
                in: TimerManager.durationRange,
                step: 3600
            )
            .disabled(timerManager.phase != .idle)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
    }
}

private struct HapticFeedbackSection: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Haptics")
                .font(.headline)
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Strength")
                    Spacer()
                    Text("\(Int(timerManager.hapticStrength * 100))%")
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                .font(.subheadline)
                Slider(value: $timerManager.hapticStrength, in: 0.15...1.0, step: 0.05)
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Pulse length")
                    Spacer()
                    Text(String(format: "%.2f s", timerManager.hapticDurationSeconds))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                .font(.subheadline)
                Slider(value: $timerManager.hapticDurationSeconds, in: 0.05...1.5, step: 0.05)
            }
            Button {
                timerManager.previewIntervalHaptic()
            } label: {
                Label("Test pulse", systemImage: "waveform.path")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
    }
}

private struct SessionControlsSection: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        Group {
            switch timerManager.phase {
            case .idle:
                Button {
                    timerManager.start()
                } label: {
                    Text("Start")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                }
                .buttonStyle(.borderedProminent)
                .tint(.green)
            case .running:
                HStack(spacing: 12) {
                    Button {
                        timerManager.pause()
                    } label: {
                        Text("Pause")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.orange)

                    Button {
                        timerManager.stop()
                    } label: {
                        Text("Stop")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.red)
                }
            case .paused:
                HStack(spacing: 12) {
                    Button {
                        timerManager.resume()
                    } label: {
                        Text("Resume")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.green)

                    Button {
                        timerManager.stop()
                    } label: {
                        Text("Stop")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.red)
                }
            }
        }
    }
}

private struct SessionStatusRow: View {
    @Bindable var timerManager: TimerManager

    var body: some View {
        HStack {
            Image(systemName: timerManager.phase == .paused ? "pause.circle" : "waveform.path")
            Text(timerManager.timeRemainingLabel)
        }
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
    }
}

#Preview {
    ContentView()
}
