import AppIntents
import SwiftUI
import WidgetKit

// Phase 45: コントロールセンターから Muse Dash を開くボタン（iOS 18+）。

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
