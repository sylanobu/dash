import AppIntents
import SwiftUI
import WidgetKit

// 今日のタスクウィジェット（Phase 48 で最終仕様 v2 へ全面改訂）。
// 世界観はアプリ本体と同一（明るい地＋ガラスカード）。目安時間・進捗バー・
// 「ほかN件」は出さない。ボタンはマークのみ（▶❚❚■）、■は記録終了のみ。
// 完了は一覧のチェックで行う。期限超過は題名を朱にする。
// データはアプリが App Group へ書いたスナップショット v3。

struct DashEntry: TimelineEntry {
  var date: Date
  var snapshot: DashSnapshot?
}

struct DashProvider: TimelineProvider {
  func placeholder(in context: Context) -> DashEntry {
    DashEntry(date: Date(), snapshot: DashSnapshot.sample())
  }

  func getSnapshot(in context: Context, completion: @escaping (DashEntry) -> Void) {
    if context.isPreview {
      completion(DashEntry(date: Date(), snapshot: DashSnapshot.sample()))
      return
    }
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
    .description("今日のタスクと学習タイマーを表示します")
    .supportedFamilies([
      .systemSmall,
      .systemMedium,
      .systemLarge,
      .accessoryRectangular,
      .accessoryCircular,
      .accessoryInline,
    ])
    .contentMarginsDisabled()
  }
}

struct DashWidgetView: View {
  @Environment(\.widgetFamily) private var envFamily
  var entry: DashEntry
  /// プレビューハーネス用（実機では環境値を使う）
  var familyOverride: WidgetFamily? = nil

  private var family: WidgetFamily { familyOverride ?? envFamily }

  var body: some View {
    content
      .containerBackground(for: .widget) {
        DashWidgetBackground()
      }
  }

  @ViewBuilder
  private var content: some View {
    if let snap = entry.snapshot, !snap.isStale(on: entry.date) {
      switch family {
      case .systemMedium:
        MediumView(snap: snap, now: entry.date)
      case .systemLarge:
        LargeView(snap: snap, now: entry.date)
      case .accessoryRectangular:
        AccessoryRectangularView(snap: snap, now: entry.date)
      case .accessoryCircular:
        AccessoryCircularView(snap: snap)
      case .accessoryInline:
        Text(inlineText(snap))
      default:
        SmallView(snap: snap, now: entry.date)
      }
    } else {
      DashStaleView()
    }
  }

  private func inlineText(_ snap: DashSnapshot) -> String {
    if snap.tasks.isEmpty { return "タスクはありません" }
    if snap.remainingCount == 0 { return "今日のタスク完了" }
    return snap.statsLine(at: entry.date)
  }
}

// MARK: - 小（158×158、内側134×130）確定仕様

struct SmallView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    Group {
      if snap.timer.isActive {
        runningBody
      } else {
        normalBody
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }

  private var header: some View {
    HStack(spacing: 4) {
      if snap.timer.isActive {
        LiveDot(paused: snap.timer.isPaused)
        Text("計測中")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .fixedSize(horizontal: true, vertical: false)
      } else {
        Text("今日のタスク")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .fixedSize(horizontal: true, vertical: false)
      }
      Spacer(minLength: 2)
      Text("残り\(snap.remainingCount)件")
        .font(.system(size: 14, weight: .semibold).monospacedDigit())
        .foregroundStyle(DashColor.ink)
        .fixedSize(horizontal: true, vertical: false)
    }
    .frame(height: 16)
  }

  private var normalBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer(minLength: 0)
      if snap.tasks.isEmpty {
        Text("タスクはありません")
          .font(.system(size: 13))
          .foregroundStyle(DashColor.slate)
        Spacer(minLength: 0)
      } else if snap.remainingCount == 0 {
        allDoneBody
      } else if let next = snap.remainingTasks.first {
        // 白ボックス52pt（68pt帯の中央）
        GlassCard {
          HStack(spacing: 2) {
            Button(intent: ToggleTaskIntent(taskID: next.id ?? "", done: true)) {
              SquareCheckBox()
            }
            .buttonStyle(.plain)
            .disabled(next.id == nil)
            .accessibilityLabel("タスクを完了する")
            TwoLineTitle(material: next.materialText, content: next.title)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 6)
          .frame(height: 52)
        }
        Spacer(minLength: 0)
        HStack(alignment: .bottom, spacing: 4) {
          StatsTwoLines(snap: snap, now: now)
          Spacer(minLength: 0)
          TaskTimerControl(snap: snap, task: next, size: 32, hitWidth: 32)
        }
        .frame(height: 38, alignment: .bottom)
      }
    }
  }

  private var allDoneBody: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("今日の実績")
        .font(.system(size: 11))
        .foregroundStyle(DashColor.slate)
      if let actual = snap.actualText(at: now) {
        Text(actual)
          .font(.system(size: 30, weight: .semibold).monospacedDigit())
          .foregroundStyle(DashColor.ink)
      }
      Text("\(snap.doneCountValue)件完了")
        .font(.system(size: 11.5))
        .foregroundStyle(DashColor.slate)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var runningBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: 6)
      TwoLineTitle(material: snap.timer.materialText, content: snap.timer.contentText)
        .frame(height: 32, alignment: .topLeading)
      Spacer().frame(height: 4)
      ElapsedLiveText(timer: snap.timer, size: 30)
        .frame(height: 36, alignment: .leading)
      Spacer(minLength: 0)
      HStack(alignment: .bottom, spacing: 4) {
        StatsTwoLines(snap: snap, now: now)
        Spacer(minLength: 0)
        TimerControlPair(timer: snap.timer, size: 32, hitWidth: 32)
      }
      .frame(height: 30, alignment: .bottom)
    }
  }
}

// MARK: - 中（338×158、内側314×136）

struct MediumView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    Group {
      if snap.timer.isActive {
        runningBody
      } else if snap.tasks.isEmpty {
        emptyBody
      } else if snap.remainingCount == 0 {
        allDoneBody
      } else {
        normalBody
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }

  private var header: some View {
    HStack(spacing: 6) {
      Text("今日のタスク")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(DashColor.ink)
      Spacer(minLength: 4)
      Text(snap.statsLine(at: now))
        .font(.system(size: 11.5).monospacedDigit())
        .foregroundStyle(DashColor.slate)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }
    .frame(height: 20)
  }

  private var normalBody: some View {
    VStack(alignment: .leading, spacing: 6) {
      header
      GlassCard {
        VStack(spacing: 0) {
          ForEach(Array(snap.remainingTasks.prefix(3).enumerated()), id: \.offset) { _, task in
            TaskRow(snap: snap, task: task, height: 30)
          }
        }
        .padding(.bottom, 4)
        .bottomDissolve(active: snap.remainingTasks.count > 3, totalHeight: 94)
        .padding(.horizontal, 8)
        .padding(.top, 4)
      }
      Spacer(minLength: 0)
    }
  }

  private var runningBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      // 題名帯24（右の残り件数は統計帯と重複するので出さない。
      // 一時停止中は文字を書かず青い❚❚アイコンのみ＋タスク名）
      HStack(spacing: 6) {
        if snap.timer.isPaused {
          Image(systemName: "pause.fill")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(DashColor.blue)
        } else {
          LiveDot(paused: false)
        }
        OneLineTitle(
          material: snap.timer.materialText,
          content: snap.timer.contentText,
          size: 14,
          weight: .semibold
        )
        Spacer(minLength: 4)
      }
      .frame(height: 24)
      // 経過帯54
      HStack(spacing: 8) {
        ElapsedLiveText(timer: snap.timer, size: 48)
        Spacer(minLength: 0)
        TimerControlPair(timer: snap.timer, size: 42)
      }
      .frame(height: 54)
      // 統計帯36（3列・細い縦罫）
      HStack(spacing: 0) {
        statColumn(label: "残り", value: "\(snap.remainingCount)件")
        divider
        statColumn(label: "完了", value: "\(snap.doneCountValue)件")
        divider
        statColumn(label: "実績", value: snap.actualText(at: now) ?? "—")
      }
      .frame(height: 36)
    }
  }

  private var divider: some View {
    Rectangle()
      .fill(DashColor.slate.opacity(0.25))
      .frame(width: 1, height: 24)
  }

  private func statColumn(label: String, value: String) -> some View {
    VStack(spacing: 1) {
      Text(label)
        .font(.system(size: 10))
        .foregroundStyle(DashColor.slate)
      Text(value)
        .font(.system(size: 13, weight: .semibold).monospacedDigit())
        .foregroundStyle(DashColor.ink)
    }
    .frame(maxWidth: .infinity)
  }

  /// 全完了は見出しのみ（統計行は出さない）
  private var allDoneHeader: some View {
    HStack(spacing: 6) {
      Text("今日のタスク")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(DashColor.ink)
      Spacer(minLength: 4)
    }
    .frame(height: 20)
  }

  private var allDoneBody: some View {
    VStack(alignment: .leading, spacing: 6) {
      allDoneHeader
      GlassCard {
        HStack(alignment: .top, spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            Text("今日の実績")
              .font(.system(size: 11))
              .foregroundStyle(DashColor.slate)
            if let actual = snap.actualText(at: now) {
              Text(actual)
                .font(.system(size: 34, weight: .semibold).monospacedDigit())
                .foregroundStyle(DashColor.ink)
            }
            Text("\(snap.doneCountValue)件完了")
              .font(.system(size: 11.5))
              .foregroundStyle(DashColor.slate)
          }
          .frame(width: 110, alignment: .leading)
          DissolvingList(rows: snap.recentCompletedList, rowHeight: 26, maxRows: 4, fadeStartOverride: 58, fadeLength: 34) { item in
            CompletedRow(item: item, showElapsed: false)
          }
        }
        .padding(10)
        .frame(height: 108)
      }
      Spacer(minLength: 0)
    }
  }

  private var emptyBody: some View {
    VStack(alignment: .leading, spacing: 6) {
      header
      Spacer(minLength: 0)
      Text("タスクはありません")
        .font(.system(size: 13))
        .foregroundStyle(DashColor.slate)
      Spacer(minLength: 0)
    }
  }
}

// MARK: - 大（338×354、内側314×330）

struct LargeView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    Group {
      if snap.timer.isActive {
        runningBody
      } else if snap.tasks.isEmpty {
        emptyBody
      } else if snap.remainingCount == 0 {
        allDoneBody
      } else {
        normalBody
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }

  private var header: some View {
    HStack(spacing: 6) {
      Text("今日のタスク")
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(DashColor.ink)
      Spacer(minLength: 4)
      Text(snap.statsLine(at: now))
        .font(.system(size: 11.5).monospacedDigit())
        .foregroundStyle(DashColor.slate)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
    }
    .frame(height: 20)
  }

  /// 通常: 見出し20＋間隔12＋カード298。カード内286ptを
  /// 残り行34pt×最大6→完了済み（下端まで詰め、切れる場合は最後の30ptを
  /// フェード）→教材別実績→次の予定 の順で埋める（計測中と同じ予算配分）。
  private var normalBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: 12)
      GlassCard {
        cardContent(plan: normalPlan, inner: 286)
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .frame(height: 298, alignment: .topLeading)
      }
    }
  }

  private var normalPlan: CardPlan {
    makeCardPlan(inner: 286, remaining: snap.remainingTasks, baseHeight: { _ in 34 })
  }

  /// 計測中: 見出し30＋間隔10＋カード192＋間隔10＋タイマー帯88
  private var runningBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 6) {
        Text("今日のタスク")
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(DashColor.ink)
        Spacer(minLength: 4)
        Text(snap.statsLine(at: now))
          .font(.system(size: 11.5).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .lineLimit(1)
          .minimumScaleFactor(0.8)
      }
      .frame(height: 30)
      Spacer().frame(height: 10)
      GlassCard {
        cardContent(plan: runningPlan, inner: 180)
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .frame(height: 192, alignment: .topLeading)
      }
      Spacer().frame(height: 10)
      VStack(alignment: .leading, spacing: 6) {
        Rectangle()
          .fill(DashColor.slate.opacity(0.25))
          .frame(height: 1)
        HStack(spacing: 8) {
          LiveDot(paused: snap.timer.isPaused, size: 9)
          OneLineTitle(
            material: snap.timer.materialText,
            content: snap.timer.contentText,
            size: 16,
            weight: .semibold
          )
          Spacer(minLength: 4)
        }
        HStack(spacing: 8) {
          ElapsedLiveText(timer: snap.timer, size: 40)
          Spacer(minLength: 0)
          TimerControlPair(timer: snap.timer, size: 44)
        }
      }
      .frame(height: 88, alignment: .topLeading)
    }
  }

  private var runningPlan: CardPlan {
    makeCardPlan(
      inner: 180,
      remaining: snap.remainingTasks.filter { $0.id != snap.timer.taskId },
      baseHeight: { count in count >= 5 ? 30 : (count == 4 ? 34 : 36) }
    )
  }

  /// カード内を 残り行→完了済み→教材別実績→次の予定 の順で埋める
  /// （仕様v2の予算配分＋2026-12-09 確定の溶け方）。
  /// 完了済みは下端まで詰め、切れる場合は最後の30ptをフェード（B）して
  /// カード下端で透明にする。全項目が収まる場合はフェードなし。
  private func cardContent(plan: CardPlan, inner: CGFloat) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if plan.topPad > 0 { Spacer().frame(height: plan.topPad) }
      remainingSection(plan)
      completedSection(plan)
      materialSection(plan)
      nextSection(plan)
      Spacer(minLength: 0)
    }
  }

  private struct CardPlan {
    var remaining: [DashSnapshot.Task]
    var remainingTruncated: Bool
    var rowHeight: CGFloat
    var completedRows: Int
    var completedRowHeight: CGFloat
    var materialRows: Int
    var showNext: Bool
    var topPad: CGFloat
  }

  private func makeCardPlan(inner: CGFloat, remaining: [DashSnapshot.Task], baseHeight: (Int) -> CGFloat) -> CardPlan {
    let baseRowHeight = baseHeight(remaining.count)
    let shownRemaining = Array(remaining.prefix(6))
    var budget = inner - baseRowHeight * CGFloat(shownRemaining.count)
    let completed = snap.recentCompletedList
    var completedRows = 0
    var completedTruncated = false
    if !completed.isEmpty, budget >= 16 + 26 {
      let capacity = Int((budget - 16) / 26)
      completedRows = min(completed.count, capacity)
      completedTruncated = completed.count > completedRows
      budget -= 16 + CGFloat(completedRows) * 26
    }
    var materialRows = 0
    var showNext = false
    if !completedTruncated {
      if !snap.materialActualList.isEmpty, budget >= 16 + 24 {
        materialRows = min(3, snap.materialActualList.count, Int((budget - 16) / 24))
        budget -= 16 + CGFloat(materialRows) * 24
      }
      showNext = snap.nextEvent(at: now) != nil && budget >= 24
      if showNext { budget -= 24 }
    }
    // 余りの配分: 切れている完了済みは行高を伸ばして下端に合わせ、
    // それ以外は残り行を最大40ptまで伸ばす
    var rowHeight = baseRowHeight
    var completedRowHeight: CGFloat = 26
    let remainingTruncated = remaining.count > shownRemaining.count
    if completedTruncated, completedRows > 0 {
      completedRowHeight = 26 + budget / CGFloat(completedRows)
      budget = 0
    } else if remainingTruncated, completedRows == 0, materialRows == 0, !showNext, !shownRemaining.isEmpty {
      // 残り行だけでカードを満たし、下端で切れる場合
      rowHeight = inner / CGFloat(shownRemaining.count)
      budget = 0
    } else if !shownRemaining.isEmpty, budget > 0 {
      let stretch = min(budget / CGFloat(shownRemaining.count), 40 - baseRowHeight)
      if stretch > 0 {
        rowHeight += stretch
        budget -= stretch * CGFloat(shownRemaining.count)
      }
    }
    return CardPlan(
      remaining: shownRemaining,
      remainingTruncated: remainingTruncated,
      rowHeight: rowHeight,
      completedRows: completedRows,
      completedRowHeight: completedRowHeight,
      materialRows: materialRows,
      showNext: showNext,
      topPad: budget > 8 ? budget / 2 : 0
    )
  }

  @ViewBuilder
  private func remainingSection(_ plan: CardPlan) -> some View {
    let dissolve = plan.remainingTruncated && plan.completedRows == 0 && plan.materialRows == 0 && !plan.showNext
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(plan.remaining.enumerated()), id: \.offset) { _, task in
        TaskRow(snap: snap, task: task, height: plan.rowHeight)
      }
    }
    .bottomDissolve(active: dissolve, totalHeight: plan.rowHeight * CGFloat(plan.remaining.count))
  }

  @ViewBuilder
  private func completedSection(_ plan: CardPlan) -> some View {
    if plan.completedRows > 0 {
      sectionHeading("完了済み")
      DissolvingList(rows: snap.recentCompletedList, rowHeight: plan.completedRowHeight, maxRows: plan.completedRows) { item in
        CompletedRow(item: item)
      }
      .frame(height: CGFloat(plan.completedRows) * plan.completedRowHeight)
    }
  }

  @ViewBuilder
  private func materialSection(_ plan: CardPlan) -> some View {
    if plan.materialRows > 0 {
      sectionHeading("教材別実績")
      ForEach(Array(snap.materialActualList.prefix(plan.materialRows).enumerated()), id: \.offset) { _, m in
        HStack(spacing: 6) {
          Text(m.material)
            .font(.system(size: 12))
            .foregroundStyle(DashColor.ink)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
          Spacer(minLength: 4)
          Text(formatHHMM(m.minutes))
            .font(.system(size: 11).monospacedDigit())
            .foregroundStyle(DashColor.slate)
        }
        .frame(height: 24)
      }
    }
  }

  @ViewBuilder
  private func nextSection(_ plan: CardPlan) -> some View {
    if plan.showNext, let next = snap.nextEvent(at: now), let start = next.startDate {
      HStack(spacing: 6) {
        Text("次の予定")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
        Text("\(DashSnapshot.hhmm(start)) \(next.title)")
          .font(.system(size: 12))
          .foregroundStyle(DashColor.ink)
          .lineLimit(1)
        Spacer(minLength: 0)
      }
      .frame(height: 24)
    }
  }

  private func sectionHeading(_ text: String) -> some View {
    Text(text)
      .font(.system(size: 11, weight: .semibold))
      .foregroundStyle(DashColor.slate)
      .frame(height: 16, alignment: .leading)
  }

  private var allDoneBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: 12)
      GlassCard {
        VStack(alignment: .leading, spacing: 8) {
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("今日の実績")
              .font(.system(size: 12))
              .foregroundStyle(DashColor.slate)
            if let actual = snap.actualText(at: now) {
              Text(actual)
                .font(.system(size: 34, weight: .semibold).monospacedDigit())
                .foregroundStyle(DashColor.ink)
            }
            Text("\(snap.doneCountValue)件完了")
              .font(.system(size: 12))
              .foregroundStyle(DashColor.slate)
          }
          DissolvingList(rows: snap.recentCompletedList, rowHeight: 28, maxRows: 6) { item in
            CompletedRow(item: item)
          }
        }
        .padding(12)
      }
      Spacer(minLength: 0)
    }
  }

  private var emptyBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer(minLength: 0)
      Text("タスクはありません")
        .font(.system(size: 13))
        .foregroundStyle(DashColor.slate)
      Spacer(minLength: 0)
    }
  }
}

// MARK: - 共通の行

/// タスク1行（チェック20・題名1行・▶24）。行全体がタップ判定
struct TaskRow: View {
  var snap: DashSnapshot
  var task: DashSnapshot.Task
  var height: CGFloat = 30

  var body: some View {
    HStack(spacing: 2) {
      Button(intent: ToggleTaskIntent(taskID: task.id ?? "", done: true)) {
        SquareCheckBox(hitSize: height)
      }
      .buttonStyle(.plain)
      .disabled(task.id == nil)
      .accessibilityLabel("タスクを完了する")
      Link(destination: URL(string: "musedash://kadai")!) {
        HStack(spacing: 4) {
          OneLineTitle(material: task.materialText, content: task.title, overdue: task.isOverdue)
          Spacer(minLength: 4)
        }
        .contentShape(Rectangle())
      }
      TaskTimerControl(snap: snap, task: task, size: 24, hitHeight: height)
    }
    .frame(height: height)
  }
}

// MARK: - ロック画面（表示専用）

struct AccessoryRectangularView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack(spacing: 4) {
        Text("今日のタスク")
          .font(.system(size: 12, weight: .semibold))
          .widgetAccentable()
        Spacer(minLength: 4)
        Text("残り\(snap.remainingCount)件")
          .font(.system(size: 12).monospacedDigit())
      }
      if snap.tasks.isEmpty {
        Text("タスクはありません")
          .font(.system(size: 12))
      } else if snap.remainingCount == 0 {
        Text("すべて完了")
          .font(.system(size: 12))
      } else if let next = snap.remainingTasks.first {
        OneLineTitle(material: next.materialText, content: next.title, size: 12)
      }
      if snap.timer.isActive {
        HStack(spacing: 4) {
          Image(systemName: snap.timer.isPaused ? "pause.fill" : "timer")
            .font(.system(size: 10))
          if snap.timer.isPaused {
            Text("一時停止中 \(formatElapsed(snap.timer.accumulatedMsValue / 1000))")
              .font(.system(size: 11).monospacedDigit())
          } else {
            Text(
              timerInterval: snap.timer.effectiveStartDate...snap.timer.effectiveStartDate.addingTimeInterval(12 * 3600),
              countsDown: false
            )
            .font(.system(size: 11).monospacedDigit())
          }
        }
      } else if let actual = snap.actualText(at: now) {
        Text("完了\(snap.doneCountValue)件・実績\(actual)")
          .font(.system(size: 11).monospacedDigit())
      }
    }
    .padding(6)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct AccessoryCircularView: View {
  var snap: DashSnapshot

  var body: some View {
    VStack(spacing: 0) {
      Text("残り")
        .font(.system(size: 10))
      Text("\(snap.remainingCount)")
        .font(.system(size: 24, weight: .bold).monospacedDigit())
    }
    .widgetURL(URL(string: "musedash://"))
  }
}
