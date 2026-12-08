import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

// 学習タイマーの Live Activity（Phase 48 で最終仕様 v2 へ全面改訂）。
// ロック画面は明るい地（#EDF1F5）、●＋「教材│内容」1行、経過34pt左下、
// ❚❚■ 40pt右下。統計は出さない。■は記録終了のみ（完了ボタンなし）。
// 一時停止中は経過を灰色で凍結し ▶■ と「一時停止中」を青で出す。
// Dynamic Island 展開は黒地でロック画面を再現（カメラ帯の下）。
// サーバープッシュは使わない（無料 Personal Team の制約）。

struct TimerLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: TimerActivityAttributes.self) { context in
      TimerLockScreenView(
        materialName: context.attributes.materialName,
        taskName: context.attributes.taskName,
        state: context.state
      )
      .padding(14)
      .activityBackgroundTint(DashColor.ground)
      .activitySystemActionForegroundColor(DashColor.ink)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          HStack(spacing: 6) {
            LiveDot(paused: context.state.isPaused)
            OneLineTitle(
              material: context.attributes.taskName == nil ? "" : context.attributes.materialName,
              content: context.attributes.taskName ?? context.attributes.materialName,
              size: 15,
              weight: .semibold,
              color: .white,
              materialDimmed: false
            )
          }
        }
        DynamicIslandExpandedRegion(.trailing) {
          ElapsedText(state: context.state)
            .font(.system(size: 15, weight: .semibold).monospacedDigit())
            .foregroundStyle(context.state.isPaused ? Color.gray : Color.white)
        }
        DynamicIslandExpandedRegion(.bottom) {
          TimerExpandedBottomView(state: context.state)
        }
      } compactLeading: {
        if context.state.isPaused {
          Image(systemName: "pause.fill")
            .font(.system(size: 12))
            .foregroundStyle(.gray)
        } else {
          LiveDot(paused: false, size: 8)
        }
      } compactTrailing: {
        ElapsedText(state: context.state)
          .font(.system(size: 13).monospacedDigit())
          .foregroundStyle(context.state.isPaused ? Color.gray : Color.white)
      } minimal: {
        MinimalElapsedText(state: context.state)
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(context.state.isPaused ? Color.gray : Color.white)
      }
      .widgetURL(URL(string: "musedash://"))
      .keylineTint(DashColor.blue)
    }
  }
}

/// ロック画面の Live Activity 表示（プレビュー描画用に独立させた実体）
struct TimerLockScreenView: View {
  var materialName: String
  var taskName: String? = nil
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 6) {
        LiveDot(paused: state.isPaused, size: 9)
        OneLineTitle(
          material: taskName == nil ? "" : materialName,
          content: taskName ?? materialName,
          size: 15,
          weight: .semibold,
          materialDimmed: false
        )
        Spacer(minLength: 4)
        if state.isPaused {
          Text("一時停止中")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(DashColor.blue)
        }
      }
      HStack(alignment: .bottom, spacing: 8) {
        ElapsedText(state: state)
          .font(.system(size: 34, weight: .semibold).monospacedDigit())
          .foregroundStyle(state.isPaused ? DashColor.faint : DashColor.ink)
        Spacer(minLength: 0)
        ActivityButtons(state: state, size: 40)
      }
    }
  }
}

/// Dynamic Island 展開時の下段（黒地版の経過＋ボタン）
struct TimerExpandedBottomView: View {
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    HStack(alignment: .bottom, spacing: 8) {
      ElapsedText(state: state)
        .font(.system(size: 28, weight: .semibold).monospacedDigit())
        .foregroundStyle(state.isPaused ? Color.gray : Color.white)
      if state.isPaused {
        Text("一時停止中")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(DashColor.blue)
      }
      Spacer(minLength: 0)
      ActivityButtons(state: state, size: 36, onDark: true)
    }
  }
}

/// Live Activity の操作ボタン（❚❚■ / 一時停止中は▶■。完了ボタンは置かない）
struct ActivityButtons: View {
  var state: TimerActivityAttributes.ContentState
  var size: CGFloat = 40
  var onDark: Bool = false

  var body: some View {
    HStack(spacing: 4) {
      if state.isPaused {
        Button(intent: ResumeTimerIntent()) {
          MarkButton(mark: .play, size: size, onDark: onDark)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを再開する")
      } else {
        Button(intent: PauseTimerIntent()) {
          MarkButton(mark: .pause, size: size, onDark: onDark)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを一時停止する")
      }
      Button(intent: StopTimerIntent()) {
        MarkButton(mark: .stop, size: size, onDark: onDark)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("タイマーを終了する")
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

/// ミニマル表示用（1時間以上は秒を落とす）
struct MinimalElapsedText: View {
  var state: TimerActivityAttributes.ContentState

  var body: some View {
    if state.isPaused {
      Text(formatElapsedCompact(state.accumulatedSeconds))
    } else {
      // 経過が1時間を超えたら H:MM になるよう、開始からの実経過で切り替える
      let elapsed = Date().timeIntervalSince(state.effectiveStart)
      if elapsed >= 3600 {
        Text(formatElapsedCompact(elapsed))
      } else {
        Text(
          timerInterval: state.effectiveStart...state.effectiveStart.addingTimeInterval(3600),
          countsDown: false
        )
      }
    }
  }
}
