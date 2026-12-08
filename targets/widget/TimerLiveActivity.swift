import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

// 学習タイマーの Live Activity（Phase 45 + Phase 46）。
// ロック画面と Dynamic Island に出す「計測中」の面で、通知センターの
// 通知ではない。経過時間は timerInterval テキストが自動更新する。
// サーバープッシュ更新・プッシュ開始は使わない（無料 Personal Team では
// aps-environment 権限に署名できないため。開始・更新・終了はすべて
// 端末内ローカル）。一時停止中は静的な経過表示＋「一時停止中」。
// Phase 46: 教材名・大きな経過時間・残り件数と進捗・操作ボタンを明示。

struct TimerLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TimerActivityAttributes.self) { context in
      TimerLockScreenView(materialName: context.attributes.materialName, state: context.state)
        .padding()
        .activityBackgroundTint(Color(red: 0.06, green: 0.09, blue: 0.24))
        .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label(context.attributes.materialName, systemImage: "timer")
            .font(.caption.bold())
            .lineLimit(1)
        }
        DynamicIslandExpandedRegion(.trailing) {
          ElapsedText(state: context.state)
            .font(.caption.bold())
            .monospacedDigit()
        }
        DynamicIslandExpandedRegion(.bottom) {
          TimerExpandedBottomView(state: context.state)
        }
      } compactLeading: {
        Image(systemName: "timer")
          .foregroundStyle(Color(red: 0.55, green: 0.7, blue: 1.0))
      } compactTrailing: {
        ElapsedText(state: context.state)
          .font(.caption2)
          .monospacedDigit()
      } minimal: {
        ElapsedText(state: context.state)
          .font(.caption2)
          .monospacedDigit()
      }
      .widgetURL(URL(string: "musedash://"))
      .keylineTint(Color(red: 0.23, green: 0.36, blue: 1.0))
    }
  }
}


/// ロック画面の Live Activity 表示（プレビュー描画用に独立させた実体）
struct TimerLockScreenView: View {
  var materialName: String
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: "timer")
          .font(.title3)
          .foregroundStyle(Color(red: 0.55, green: 0.7, blue: 1.0))
        VStack(alignment: .leading, spacing: 2) {
          Text(materialName)
            .font(.headline)
            .lineLimit(1)
          Text(metaText(state))
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        Spacer(minLength: 8)
        VStack(alignment: .trailing, spacing: 2) {
          ElapsedText(state: state)
            .font(.title2.bold())
            .monospacedDigit()
          if state.isPaused {
            Text("一時停止中")
              .font(.caption2)
              .foregroundStyle(.secondary)
          }
        }
      }
      ActivityButtons(state: state)
    }
  }
}

/// Dynamic Island 展開時の下段（メタ＋ボタン）
struct TimerExpandedBottomView: View {
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text(metaText(state))
          .font(.caption2)
          .lineLimit(1)
        Spacer(minLength: 4)
        if state.isPaused {
          Text("一時停止中")
            .font(.caption2)
        }
      }
      ActivityButtons(state: state)
    }
  }
}

func metaText(_ state: TimerActivityAttributes.ContentState) -> String {
  "残り \(state.remainingCount)件 · 進捗 \(Int(state.progress * 100))%"
}

/// Live Activity の操作ボタン
/// （計測中: 一時停止・終了・完了して停止／一時停止中: 再開・終了・完了して停止）
struct ActivityButtons: View {
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    HStack(spacing: 6) {
      if state.isPaused {
        Button(intent: ResumeTimerIntent()) {
          Label("再開", systemImage: "play.fill")
            .font(.caption2.bold())
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(Capsule().fill(Color(red: 0.23, green: 0.36, blue: 1.0)))
        }
        .buttonStyle(.plain)
      } else {
        Button(intent: PauseTimerIntent()) {
          Label("一時停止", systemImage: "pause.fill")
            .font(.caption2.bold())
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(Capsule().fill(.white.opacity(0.18)))
        }
        .buttonStyle(.plain)
      }
      Button(intent: StopTimerIntent()) {
        Label("終了", systemImage: "stop.fill")
          .font(.caption2.bold())
          .padding(.horizontal, 10)
          .padding(.vertical, 7)
          .background(Capsule().fill(.white.opacity(0.18)))
      }
      .buttonStyle(.plain)
      if state.taskId != nil {
        Button(intent: CompleteCurrentTaskIntent()) {
          Label("完了して停止", systemImage: "checkmark")
            .font(.caption2.bold())
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(Capsule().fill(Color(red: 0.23, green: 0.36, blue: 1.0)))
        }
        .buttonStyle(.plain)
      }
      Spacer(minLength: 0)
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
