import AppIntents
import SwiftUI
import WidgetKit

// 今日のタスクウィジェット（ホーム画面 + ロック画面）。Phase 45 + Phase 46。
// データはアプリが App Group へ書いたスナップショット。日付が今日（JST）と
// 違う場合は古い数字を出さず「アプリを開いて更新」を表示する。
// Phase 46: ホーム画面ではチェックでタスク完了、再生ボタンでタイマー開始、
// 停止ボタンで終了を直接操作できる。ロック画面は表示専用（タップ領域が
// 小さく誤操作しやすいため。直接操作はホーム画面・Live Activity・
// コントロールセンターが担う）。

struct DashEntry: TimelineEntry {
  var date: Date
  var snapshot: DashSnapshot?
}

struct DashProvider: TimelineProvider {
  func placeholder(in context: Context) -> DashEntry {
    DashEntry(date: Date(), snapshot: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (DashEntry) -> Void) {
    completion(DashEntry(date: Date(), snapshot: DashSnapshot.load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<DashEntry>) -> Void) {
    let now = Date()
    let snap = DashSnapshot.load()
    let midnight = DashSnapshot.nextMidnightJst(after: now)
    // 深夜0時のエントリで日付切替（古い表示への遷移）を効かせる
    let entries = [
      DashEntry(date: now, snapshot: snap),
      DashEntry(date: midnight, snapshot: snap),
    ]
    completion(Timeline(entries: entries, policy: .after(midnight.addingTimeInterval(3600))))
  }
}

struct DashTasksWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "work.shirakatahidenobu.musedash.tasks", provider: DashProvider()) { entry in
      DashWidgetView(entry: entry)
    }
    .configurationDisplayName("今日のタスク")
    .description("今日の残りタスクと目安時間を表示します")
    .supportedFamilies([
      .systemSmall,
      .systemMedium,
      .systemLarge,
      .accessoryRectangular,
      .accessoryCircular,
      .accessoryInline,
    ])
    // Phase 46: 中ウィジェットを密に使うため余白を自前で持つ
    .contentMarginsDisabled()
  }
}

struct DashWidgetView: View {
  @Environment(\.widgetFamily) private var family
  var entry: DashEntry

  var body: some View {
    content
      .containerBackground(for: .widget) {
        LinearGradient(
          colors: [
            Color(red: 0.05, green: 0.07, blue: 0.18),
            Color(red: 0.10, green: 0.16, blue: 0.38),
            Color(red: 0.04, green: 0.32, blue: 0.38),
          ],
          startPoint: .topLeading,
          endPoint: .bottomTrailing
        )
      }
  }

  @ViewBuilder
  private var content: some View {
    if let snap = entry.snapshot, !snap.isStale(on: entry.date) {
      switch family {
      case .systemMedium:
        MediumView(snap: snap)
      case .systemLarge:
        LargeView(snap: snap)
      case .accessoryRectangular:
        AccessoryRectangularView(snap: snap)
      case .accessoryCircular:
        AccessoryCircularView(snap: snap)
      case .accessoryInline:
        Text(inlineText(snap))
      default:
        SmallView(snap: snap)
      }
    } else {
      StaleView()
    }
  }

  private func inlineText(_ snap: DashSnapshot) -> String {
    if snap.tasks.isEmpty { return "今日のタスクなし" }
    if snap.remainingCount == 0 { return "今日のタスク完了" }
    let base = "残り \(snap.remainingCount)件・目安 \(formatMinutesJa(snap.remainingMinutes))"
    return snap.timer.isPaused ? "一時停止中・\(base)" : base
  }
}

// MARK: - ホーム画面（小）

struct SmallView: View {
  var snap: DashSnapshot

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("今日のタスク")
        .font(.caption.bold())
        .foregroundStyle(.white.opacity(0.75))
      if snap.tasks.isEmpty {
        Text("タスクは\nありません")
          .font(.headline)
          .foregroundStyle(.white)
      } else if snap.remainingCount == 0 {
        Label("完了", systemImage: "checkmark.circle.fill")
          .font(.title3.bold())
          .foregroundStyle(.white)
        Text("今日のタスクはすべて終わりました")
          .font(.caption2)
          .foregroundStyle(.white.opacity(0.75))
      } else {
        HStack(alignment: .firstTextBaseline, spacing: 2) {
          Text("残り")
            .font(.subheadline)
            .foregroundStyle(.white.opacity(0.85))
          Text("\(snap.remainingCount)")
            .font(.system(size: 34, weight: .bold, design: .rounded))
            .foregroundStyle(.white)
          Text("件")
            .font(.subheadline)
            .foregroundStyle(.white.opacity(0.85))
        }
        Text("目安 \(formatMinutesJa(snap.remainingMinutes))")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.85))
        if let next = snap.remainingTasks.first {
          NextTaskRow(snap: snap, task: next)
        }
      }
      Spacer(minLength: 0)
      if snap.timer.isActive {
        TimerLine(timer: snap.timer)
      }
      ProgressBar(progress: snap.progress)
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }
}

/// 小ウィジェットの次タスク行（チェックで完了・再生/停止でタイマー操作）
struct NextTaskRow: View {
  var snap: DashSnapshot
  var task: DashSnapshot.Task

  var body: some View {
    HStack(spacing: 6) {
      Button(intent: ToggleTaskIntent(taskID: task.id ?? "", done: true)) {
        SquareCheck()
          .frame(width: 22, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(task.id == nil)
      .accessibilityLabel("タスクを完了する")
      Text(task.title)
        .font(.caption)
        .foregroundStyle(.white)
        .lineLimit(1)
      Spacer(minLength: 2)
      TimerButton(snap: snap, task: task)
    }
  }
}

// MARK: - ホーム画面（中）

struct MediumView: View {
  var snap: DashSnapshot

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      TasksHeader(snap: snap, rowLimit: 4)
      ProgressBar(progress: snap.progress, height: 3)
      if snap.tasks.isEmpty {
        Spacer(minLength: 0)
        Text("今日のタスクはありません")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.85))
        Spacer(minLength: 0)
      } else if snap.remainingTasks.isEmpty {
        Spacer(minLength: 0)
        Label("すべて終わりました", systemImage: "checkmark.circle.fill")
          .font(.subheadline.bold())
          .foregroundStyle(.white)
        Spacer(minLength: 0)
      } else {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(Array(snap.remainingTasks.prefix(4).enumerated()), id: \.offset) { _, task in
            TaskRow(snap: snap, task: task)
          }
        }
        Spacer(minLength: 0)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }
}

// MARK: - ホーム画面（大）

struct LargeView: View {
  var snap: DashSnapshot

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      TasksHeader(snap: snap, rowLimit: 10)
      ProgressBar(progress: snap.progress, height: 3)
      if snap.tasks.isEmpty {
        Spacer(minLength: 0)
        Text("今日のタスクはありません")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.85))
        Spacer(minLength: 0)
      } else if snap.remainingTasks.isEmpty {
        Spacer(minLength: 0)
        Label("すべて終わりました", systemImage: "checkmark.circle.fill")
          .font(.subheadline.bold())
          .foregroundStyle(.white)
        Spacer(minLength: 0)
      } else {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(Array(snap.remainingTasks.prefix(10).enumerated()), id: \.offset) { _, task in
            TaskRow(snap: snap, task: task)
          }
        }
        if snap.remainingCount > 10 {
          Text("ほか \(snap.remainingCount - 10)件")
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.6))
        }
        Spacer(minLength: 0)
      }
      if snap.timer.isActive {
        TimerLine(timer: snap.timer)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }
}

/// 中・大共通の1行ヘッダー（計測中は右側に計測中＋経過を出す）
struct TasksHeader: View {
  var snap: DashSnapshot
  var rowLimit: Int

  var body: some View {
    HStack(spacing: 6) {
      Text("今日のタスク")
        .font(.caption.bold())
        .foregroundStyle(.white.opacity(0.8))
      Spacer(minLength: 4)
      if snap.timer.isActive {
        HStack(spacing: 4) {
          Image(systemName: snap.timer.isPaused ? "pause.circle.fill" : "timer")
            .font(.caption2)
          Text(snap.timer.displayName)
            .font(.caption2)
            .lineLimit(1)
          if snap.timer.isPaused {
            Text(formatElapsed(snap.timer.accumulatedMsValue / 1000))
              .font(.caption2.monospacedDigit())
            Text("一時停止中")
              .font(.caption2)
          } else {
            Text(
              timerInterval: snap.timer.effectiveStartDate...snap.timer.effectiveStartDate.addingTimeInterval(12 * 3600),
              countsDown: false
            )
            .font(.caption2.monospacedDigit())
          }
          Button(intent: StopTimerIntent()) {
            Image(systemName: "stop.fill")
              .font(.caption2)
              .frame(width: 15, height: 15)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("タイマーを終了する")
        }
        .foregroundStyle(.white.opacity(0.9))
      } else {
        Text(meta)
          .font(.caption2)
          .foregroundStyle(.white.opacity(0.85))
          .lineLimit(1)
      }
    }
    .frame(height: 15)
  }

  private var meta: String {
    if snap.tasks.isEmpty { return "タスクなし" }
    if snap.remainingCount == 0 { return "すべて完了" }
    var text = "残り \(snap.remainingCount)件 · 目安 \(formatMinutesJa(snap.remainingMinutes)) · \(Int(snap.progress * 100))%"
    if snap.remainingCount > rowLimit {
      text += " · ほか\(snap.remainingCount - rowLimit)件"
    }
    return text
  }
}

/// 中ウィジェットのタスク行（四角チェック＋タイトルリンク＋再生/停止）
struct TaskRow: View {
  var snap: DashSnapshot
  var task: DashSnapshot.Task

  var body: some View {
    HStack(spacing: 6) {
      Button(intent: ToggleTaskIntent(taskID: task.id ?? "", done: true)) {
        SquareCheck()
          .frame(width: 22, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(task.id == nil)
      .accessibilityLabel("タスクを完了する")
      Link(destination: URL(string: "musedash://kadai")!) {
        HStack(spacing: 6) {
          Text(task.title)
            .font(.caption)
            .foregroundStyle(.white)
            .lineLimit(1)
          Spacer(minLength: 4)
          Text("\(task.est)分")
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.7))
        }
        .frame(height: 26)
        .contentShape(Rectangle())
      }
      TimerButton(snap: snap, task: task)
    }
    .frame(height: 26)
  }
}

/// タイマーの再生/一時停止/再開ボタン
/// （計測中のタスクは一時停止、一時停止中のタスクは再開、他タスクは非表示）
struct TimerButton: View {
  var snap: DashSnapshot
  var task: DashSnapshot.Task

  var body: some View {
    if snap.timer.state == "running" {
      if let taskId = snap.timer.taskId, taskId == task.id {
        Button(intent: PauseTimerIntent()) {
          Image(systemName: "pause.circle.fill")
            .font(.body)
            .foregroundStyle(Color(red: 1.0, green: 0.75, blue: 0.4))
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを一時停止する")
      }
    } else if snap.timer.isPaused {
      if let taskId = snap.timer.taskId, taskId == task.id {
        Button(intent: ResumeTimerIntent()) {
          Image(systemName: "play.circle.fill")
            .font(.body)
            .foregroundStyle(Color(red: 0.45, green: 0.65, blue: 1.0))
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを再開する")
      }
    } else {
      Button(intent: StartTimerIntent(taskID: task.id)) {
        Image(systemName: "play.circle.fill")
          .font(.body)
          .foregroundStyle(Color(red: 0.45, green: 0.65, blue: 1.0))
          .frame(width: 22, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(task.id == nil)
      .accessibilityLabel("タイマーを開始する")
    }
  }
}

/// アプリ側と揃えた四角チェックボックス
struct SquareCheck: View {
  var body: some View {
    RoundedRectangle(cornerRadius: 3)
      .strokeBorder(.white.opacity(0.75), lineWidth: 1.5)
      .frame(width: 16, height: 16)
  }
}

// MARK: - ロック画面（表示専用）

struct AccessoryRectangularView: View {
  var snap: DashSnapshot

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text("今日のタスク")
        .font(.caption2.bold())
        .widgetAccentable()
      if snap.tasks.isEmpty {
        Text("タスクはありません")
          .font(.caption)
      } else if snap.remainingCount == 0 {
        Text("すべて完了")
          .font(.caption)
      } else {
        Text("残り \(snap.remainingCount)件・目安 \(formatMinutesJa(snap.remainingMinutes))")
          .font(.caption)
      }
      ProgressView(value: snap.progress)
        .progressViewStyle(.linear)
    }
    .padding(6)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct AccessoryCircularView: View {
  var snap: DashSnapshot

  var body: some View {
    Gauge(value: snap.progress) {
      Text("残り")
    } currentValueLabel: {
      Text("\(snap.remainingCount)")
    }
    .gaugeStyle(.accessoryCircular)
    .widgetURL(URL(string: "musedash://"))
  }
}

// MARK: - 共通部品

struct StaleView: View {
  @Environment(\.widgetFamily) private var family

  var body: some View {
    Group {
      switch family {
      case .accessoryInline:
        Text("Muse Dash を開いて更新")
      case .accessoryCircular:
        Image(systemName: "arrow.clockwise")
      default:
        VStack(alignment: .leading, spacing: 4) {
          Image(systemName: "timer")
            .font(.title3)
          Text("アプリを開いて更新")
            .font(.caption.bold())
          Text("今日のタスクを表示します")
            .font(.caption2)
            .opacity(0.75)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
    .foregroundStyle(.white)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct ProgressBar: View {
  var progress: Double
  var height: CGFloat = 6

  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .leading) {
        Capsule()
          .fill(.white.opacity(0.22))
        Capsule()
          .fill(Color(red: 0.35, green: 0.55, blue: 1.0))
          .frame(width: max(0, geo.size.width * min(1, max(0, progress))))
      }
    }
    .frame(height: height)
  }
}

struct TimerLine: View {
  var timer: DashSnapshot.Timer

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: timer.isPaused ? "pause.circle.fill" : "timer")
        .font(.caption2)
      Text(timer.displayName)
        .font(.caption2)
        .lineLimit(1)
      if timer.isPaused {
        Text(formatElapsed(timer.accumulatedMsValue / 1000))
          .font(.caption2.monospacedDigit())
        Text("一時停止中")
          .font(.caption2)
      } else {
        Text(
          timerInterval: timer.effectiveStartDate...timer.effectiveStartDate.addingTimeInterval(12 * 3600),
          countsDown: false
        )
        .font(.caption2.monospacedDigit())
      }
      Spacer(minLength: 2)
      if timer.isPaused {
        Button(intent: ResumeTimerIntent()) {
          Image(systemName: "play.circle.fill")
            .font(.caption)
            .foregroundStyle(Color(red: 0.45, green: 0.65, blue: 1.0))
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを再開する")
      } else {
        Button(intent: PauseTimerIntent()) {
          Image(systemName: "pause.circle.fill")
            .font(.caption)
            .foregroundStyle(Color(red: 1.0, green: 0.75, blue: 0.4))
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを一時停止する")
      }
      Button(intent: StopTimerIntent()) {
        Image(systemName: "stop.circle.fill")
          .font(.caption)
          .foregroundStyle(Color(red: 1.0, green: 0.45, blue: 0.45))
          .frame(width: 22, height: 22)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("タイマーを終了する")
    }
    .foregroundStyle(.white.opacity(0.9))
  }
}
