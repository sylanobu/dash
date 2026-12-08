import ActivityKit
import AppIntents
import Foundation

// Phase 46: ウィジェット直接操作の Intent 群。
//
// - ToggleTaskIntent は AppIntent（ウィジェット拡張プロセスで動く）。
// - Start/Pause/Resume/Stop/Complete/TimerControl は LiveActivityIntent
//   （アプリプロセスで動くため Live Activity を開始・更新・終了できる）。
//   ウィジェットの Button から参照できるよう、同じ定義をアプリ側と
//   拡張側の両方に置く（Xcode のターゲット共有と同じ形。実処理は
//   WidgetActionStore）。
// アプリ側 native-app-intents/WidgetIntents.swift と同一実装。

struct ToggleTaskIntent: AppIntent {
  static var title: LocalizedStringResource = "タスクを完了する"
  static var description = IntentDescription("今日のタスクを完了・未完了に切り替えます")

  @Parameter(title: "タスクID")
  var taskID: String

  @Parameter(title: "完了")
  var done: Bool

  init() {
    taskID = ""
    done = true
  }

  init(taskID: String, done: Bool) {
    self.taskID = taskID
    self.done = done
  }

  func perform() async throws -> some IntentResult {
    await WidgetActionStore.toggle(taskId: taskID, done: done)
    return .result()
  }
}

@available(iOS 17.0, *)
struct StartTimerIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "タイマーを開始する"
  static var description = IntentDescription("学習タイマーを開始して Live Activity を表示します")

  @Parameter(title: "タスクID")
  var taskID: String?

  init() {
    taskID = nil
  }

  init(taskID: String?) {
    self.taskID = taskID
  }

  func perform() async throws -> some IntentResult {
    await WidgetActionStore.startTimer(taskId: taskID)
    return .result()
  }
}

@available(iOS 17.0, *)
struct PauseTimerIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "タイマーを一時停止する"
  static var description = IntentDescription("学習タイマーを一時停止します（記録区間を閉じます）")

  init() {}

  func perform() async throws -> some IntentResult {
    await WidgetActionStore.pauseTimer()
    return .result()
  }
}

@available(iOS 17.0, *)
struct ResumeTimerIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "タイマーを再開する"
  static var description = IntentDescription("一時停止中の学習タイマーを再開します")

  init() {}

  func perform() async throws -> some IntentResult {
    await WidgetActionStore.resumeTimer()
    return .result()
  }
}

@available(iOS 17.0, *)
struct StopTimerIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "タイマーを終了する"
  static var description = IntentDescription("学習タイマーを終了します")

  init() {}

  func perform() async throws -> some IntentResult {
    await WidgetActionStore.stopTimer()
    return .result()
  }
}

@available(iOS 17.0, *)
struct CompleteCurrentTaskIntent: LiveActivityIntent {
  static var title: LocalizedStringResource = "タスクを完了して終了する"
  static var description = IntentDescription("計測中のタスクを完了にしてタイマーを終了します")

  init() {}

  func perform() async throws -> some IntentResult {
    await WidgetActionStore.completeCurrentTask()
    return .result()
  }
}

/// コントロールセンターのタイマートグル（オン=次のタスクで開始／一時停止中は再開、オフ=終了）
@available(iOS 18.0, *)
struct TimerControlIntent: LiveActivityIntent, SetValueIntent {
  static var title: LocalizedStringResource = "学習タイマー"
  static var description = IntentDescription("学習タイマーを開始・終了します")

  @Parameter(title: "オン")
  var value: Bool

  init() {
    value = false
  }

  func perform() async throws -> some IntentResult {
    if value {
      await WidgetActionStore.startTimer(taskId: nil)
    } else {
      await WidgetActionStore.stopTimer()
    }
    return .result()
  }
}
