import AppIntents
import SwiftUI
import WidgetKit

// コントロールセンターのコントロール（iOS 18+）。Phase 45 + Phase 46。
// Phase 46: タイマートグル（オン=次のタスクで開始／一時停止中は再開、
// オフ=終了）と課題追加ボタン（アプリの課題追加フォームを開く）を追加。
// アプリを開くボタンも残す。

struct OpenDashIntent: AppIntent {
  static var title: LocalizedStringResource = "Muse Dash を開く"
  static var openAppWhenRun: Bool = true

  func perform() async throws -> some IntentResult {
    .result()
  }
}

struct DashControlWidget: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "work.shirakatahidenobu.musedash.open") {
      ControlWidgetButton(action: OpenDashIntent()) {
        Label("Muse Dash", systemImage: "timer")
      }
    }
    .displayName("Muse Dash を開く")
    .description("Muse Dash を開きます")
  }
}

struct DashTimerControlWidget: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "work.shirakatahidenobu.musedash.timer") {
      ControlWidgetToggle(isOn: WidgetActionStore.isTimerActive(), action: TimerControlIntent()) {
        Label("学習タイマー", systemImage: "timer")
      }
    }
    .displayName("学習タイマー")
    .description("次のタスクで学習タイマーを開始・終了します")
  }
}

/// 課題追加フォームを開く Intent（アプリ側で App Group の目印を読む）
struct OpenAddTaskIntent: AppIntent {
  static var title: LocalizedStringResource = "課題を追加する"
  static var openAppWhenRun: Bool = true

  func perform() async throws -> some IntentResult {
    WidgetActionStore.requestOpenAddTask()
    return .result()
  }
}

struct DashAddTaskControlWidget: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "work.shirakatahidenobu.musedash.addtask") {
      ControlWidgetButton(action: OpenAddTaskIntent()) {
        Label("課題追加", systemImage: "plus.circle.fill")
      }
    }
    .displayName("課題追加")
    .description("Muse Dash の課題追加フォームを開きます")
  }
}
