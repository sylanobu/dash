import AppIntents
import Foundation

// Phase 46: ショートカット／Siri 対応（App Shortcuts）。
//
// AppIntents のメタデータ抽出はアプリターゲットにコンパイルされた
// 型だけを拾うため、このファイルと Intent 群は config plugin
// （plugins/with-dash-app-intents.js）でアプリターゲットへ入れる。
// 実処理は WidgetActionStore（ウィジェット操作と共通）。

struct AddTaskIntent: AppIntent {
  static var title: LocalizedStringResource = "課題を追加する"
  static var description = IntentDescription("Muse Dash に課題を追加します")
  static var openAppWhenRun: Bool = false

  @Parameter(title: "課題名", requestValueDialog: IntentDialog("課題名を教えてください"))
  var title: String

  @Parameter(title: "提出期限")
  var dueDate: Date?

  @Parameter(title: "目安時間（分）")
  var estMinutes: Int?

  init() {
    title = ""
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let due = dueDate.map { DashSnapshot.jstDateString($0) }
    let sent = await WidgetActionStore.addTask(
      title: title,
      dueDate: due,
      estMinutes: estMinutes
    )
    if sent {
      return .result(
        dialog: IntentDialog(full: "課題を追加しました", supporting: "追加しました")
      )
    }
    return .result(
      dialog: IntentDialog(
        full: "接続が戻ったら課題を追加します",
        supporting: "保留中"
      )
    )
  }
}

struct TodayTasksIntent: AppIntent {
  static var title: LocalizedStringResource = "今日のタスクを確認する"
  static var description = IntentDescription("今日の残りタスクを読み上げます")
  static var openAppWhenRun: Bool = false

  init() {}

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let summary = await WidgetActionStore.todayTasksSummary()
    return .result(
      dialog: IntentDialog(full: "\(summary)", supporting: "今日のタスク")
    )
  }
}

@available(iOS 17.0, *)
struct DashAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AddTaskIntent(),
      phrases: [
        "\(.applicationName)で課題を追加",
        "\(.applicationName)に課題を追加",
        "\(.applicationName)で課題を追加して",
      ],
      shortTitle: "課題を追加",
      systemImageName: "plus.circle"
    )
    AppShortcut(
      intent: StartTimerIntent(),
      phrases: [
        "\(.applicationName)でタイマーを開始",
        "\(.applicationName)のタイマーを開始",
        "\(.applicationName)で勉強を始める",
      ],
      shortTitle: "タイマーを開始",
      systemImageName: "timer"
    )
    AppShortcut(
      intent: PauseTimerIntent(),
      phrases: [
        "\(.applicationName)でタイマーを一時停止",
        "\(.applicationName)のタイマーを一時停止",
      ],
      shortTitle: "タイマーを一時停止",
      systemImageName: "pause.circle"
    )
    AppShortcut(
      intent: ResumeTimerIntent(),
      phrases: [
        "\(.applicationName)でタイマーを再開",
        "\(.applicationName)のタイマーを再開",
      ],
      shortTitle: "タイマーを再開",
      systemImageName: "play.circle"
    )
    AppShortcut(
      intent: StopTimerIntent(),
      phrases: [
        "\(.applicationName)でタイマーを終了",
        "\(.applicationName)のタイマーを終了",
      ],
      shortTitle: "タイマーを終了",
      systemImageName: "stop.circle"
    )
    AppShortcut(
      intent: TodayTasksIntent(),
      phrases: [
        "\(.applicationName)で今日のタスクを確認",
        "\(.applicationName)の今日のタスク",
      ],
      shortTitle: "今日のタスク",
      systemImageName: "checklist"
    )
  }
}
