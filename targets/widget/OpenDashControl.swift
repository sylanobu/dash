import AppIntents
import SwiftUI
import WidgetKit

// コントロールセンターのコントロール（iOS 18+）。Phase 45 + Phase 46。
// Phase 46: タイマートグル（オン=次のタスクで開始、オフ=終了）を追加。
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
      ControlWidgetToggle(isOn: WidgetActionStore.isTimerRunning(), action: TimerControlIntent()) {
        Label("学習タイマー", systemImage: "timer")
      }
    }
    .displayName("学習タイマー")
    .description("次のタスクで学習タイマーを開始・終了します")
  }
}
