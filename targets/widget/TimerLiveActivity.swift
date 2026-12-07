import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

// 学習タイマーの Live Activity（Phase 45 + Phase 46）。
// 経過時間は timerInterval テキストが自動更新する（頻繁な更新は不要）。
// 一時停止中は静的な経過表示＋「一時停止中」。
// Phase 46: 終了ボタンと（タスク開始時の）完了ボタンを追加。

struct TimerLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TimerActivityAttributes.self) { context in
      VStack(spacing: 10) {
        HStack(spacing: 12) {
          Image(systemName: "timer")
            .font(.title2)
            .foregroundStyle(Color(red: 0.55, green: 0.7, blue: 1.0))
          VStack(alignment: .leading, spacing: 2) {
            Text(context.attributes.materialName)
              .font(.headline)
              .lineLimit(1)
            Text("残り \(context.state.remainingCount)件")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
          Spacer()
          VStack(alignment: .trailing, spacing: 2) {
            ElapsedText(state: context.state)
              .font(.title3.bold())
              .monospacedDigit()
            if context.state.isPaused {
              Text("一時停止中")
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
          }
        }
        ActivityButtons(state: context.state)
      }
      .padding()
      .activityBackgroundTint(Color(red: 0.06, green: 0.09, blue: 0.24))
      .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label(context.attributes.materialName, systemImage: "timer")
            .font(.caption)
            .lineLimit(1)
        }
        DynamicIslandExpandedRegion(.trailing) {
          ElapsedText(state: context.state)
            .font(.caption.bold())
            .monospacedDigit()
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 8) {
            HStack(spacing: 8) {
              Text(context.state.isPaused ? "一時停止中" : "計測中")
                .font(.caption2)
              ProgressView(value: context.state.progress)
                .progressViewStyle(.linear)
              Text("残り \(context.state.remainingCount)件")
                .font(.caption2)
            }
            ActivityButtons(state: context.state)
          }
        }
      } compactLeading: {
        Image(systemName: "timer")
          .foregroundStyle(Color(red: 0.55, green: 0.7, blue: 1.0))
      } compactTrailing: {
        ElapsedText(state: context.state)
          .font(.caption2)
          .monospacedDigit()
      } minimal: {
        Image(systemName: "timer")
          .foregroundStyle(Color(red: 0.55, green: 0.7, blue: 1.0))
      }
      .widgetURL(URL(string: "musedash://"))
      .keylineTint(Color(red: 0.23, green: 0.36, blue: 1.0))
    }
  }
}

/// Live Activity の操作ボタン（終了＋タスク開始時は完了）
private struct ActivityButtons: View {
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    HStack(spacing: 8) {
      Button(intent: StopTimerIntent()) {
        Label("終了", systemImage: "stop.fill")
          .font(.caption.bold())
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
          .background(Capsule().fill(.white.opacity(0.16)))
      }
      .buttonStyle(.plain)
      if state.taskId != nil {
        Button(intent: CompleteCurrentTaskIntent()) {
          Label("完了", systemImage: "checkmark")
            .font(.caption.bold())
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Capsule().fill(Color(red: 0.23, green: 0.36, blue: 1.0)))
        }
        .buttonStyle(.plain)
      }
      Spacer()
    }
  }
}

struct ElapsedText: View {
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    if state.isPaused {
      Text(formatElapsed(state.accumulatedSeconds))
    } else {
      Text(
        timerInterval: state.effectiveStart...state.effectiveStart.addingTimeInterval(12 * 3600),
        countsDown: false
      )
    }
  }
}
