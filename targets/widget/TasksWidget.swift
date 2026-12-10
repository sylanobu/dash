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
    Task {
      // サーバー取得方式: 保留キューを流してからサーバー最新を引く
      await WidgetActionStore.flushQueue()
      let snap = await WidgetServer.loadForDisplay()
      let now = Date()
      let midnight = DashSnapshot.nextMidnightJst(after: now)
      // 深夜0時のエントリで日付切替（古い表示への遷移）を効かせる
      let entries = [
        DashEntry(date: now, snapshot: snap),
        DashEntry(date: midnight, snapshot: snap),
      ]
      // アプリ側のリロードが届かなくても30分で取り直せるよう、ポリシーは短くする
      // （深夜0時のエントリで日付切替は維持）
      completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(1800))))
    }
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
    HStack(alignment: .center, spacing: 4) {
      if snap.timer.isActive {
        // 一時停止中は灰色ポチではなく青い❚❚記号（小は文字あり可）
        TimerStateGlyph(paused: snap.timer.isPaused)
        Text(snap.timer.isPaused ? "一時停止中" : "計測中")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .fixedSize(horizontal: true, vertical: false)
          .frame(height: 16, alignment: .leading)
      } else {
        Text("今日のタスク")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .fixedSize(horizontal: true, vertical: false)
          .frame(height: 16, alignment: .leading)
      }
      Spacer(minLength: 2)
      Text("残り\(snap.remainingCount)件")
        .font(.system(size: 14, weight: .semibold).monospacedDigit())
        .foregroundStyle(DashColor.ink)
        .fixedSize(horizontal: true, vertical: false)
        .frame(height: 16, alignment: .trailing)
    }
    .frame(height: 16)
  }

  /// 下段（統計2行＋ボタン）。統計とボタンの上下中央軸を揃える
  private func bottomRow<Control: View>(@ViewBuilder control: () -> Control) -> some View {
    HStack(alignment: .center, spacing: 4) {
      StatsTwoLines(snap: snap, now: now)
      Spacer(minLength: 0)
      control()
    }
    .frame(height: 38, alignment: .center)
  }

  private var normalBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      if snap.tasks.isEmpty {
        // 空状態でもカードの位置・高さは通常と同一に固定する
        Spacer(minLength: 0)
        GlassCard {
          Text("タスクはありません")
            .font(.system(size: 13))
            .foregroundStyle(DashColor.slate)
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: 52)
        }
        Spacer(minLength: 0)
        bottomRow {
          Color.clear.frame(width: 32, height: 38)
        }
      } else if snap.remainingCount == 0 {
        Spacer().frame(height: 6)
        allDoneBody
      } else if let next = snap.remainingTasks.first {
        Spacer(minLength: 0)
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
        bottomRow {
          TaskTimerControl(snap: snap, task: next, size: 32, hitHeight: 38, hitWidth: 32)
        }
      }
    }
  }

  /// 全完了（小）: 実績ブロックを上段に固定し、実績と件数は横並び1段。
  /// リストはその下で重ならない配置（2行＋フェード）。行間は4pt
  /// （2026-12-09 ラウンド5: タスクごとに少し余白を、本人指示）。
  /// 内訳: 見出し16＋間隔6＋実績48（ラベル13＋数字35）＋間隔4＋リスト56＝130
  /// リスト56の内訳: 行20＋行間4＋行20＋行間4＋3行目の溶ける部分8
  private var allDoneBody: some View {
    let completed = snap.recentCompletedList
    let listHeight: CGFloat = completed.count > 2
      ? 56
      : max(0, CGFloat(completed.count) * 24 - 4)
    return VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        Text("今日の実績")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
          .frame(height: 13, alignment: .leading)
        HStack(alignment: .lastTextBaseline, spacing: 6) {
          if let actual = snap.actualText(at: now) {
            Text(actual)
              .font(.system(size: 30, weight: .semibold).monospacedDigit())
              .foregroundStyle(DashColor.ink)
              .lineLimit(1)
              .minimumScaleFactor(0.7)
          }
          Spacer(minLength: 4)
          Text("\(snap.doneCountValue)件完了")
            .font(.system(size: 12))
            .foregroundStyle(DashColor.slate)
            .lineLimit(1)
        }
        .frame(height: 35, alignment: .leading)
      }
      .frame(height: 48, alignment: .topLeading)
      Spacer().frame(height: 4)
      DissolvingList(rows: completed, rowHeight: 20, rowSpacing: 4, maxRows: 3, visibleHeight: listHeight) { item in
        CompletedRow(item: item, showElapsed: false)
      }
      .frame(height: 56, alignment: completed.count > 2 ? .topLeading : .center)
      Spacer().frame(height: 4)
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
      bottomRow {
        TimerControlPair(timer: snap.timer, size: 32, hitHeight: 38, hitWidth: 32)
      }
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

  /// 通常: 見出し20＋間隔6＋カード108（全完了と同一ジオメトリ。
  /// 全完了側の位置を正として通常側を合わせる。2026-12-09 本人指示）。
  /// カード内は上余白6＋3行×28＝90 まで完全表示し、4行目を下端18ptで
  /// 溶かす（フェード開始は3行目の直後＝90pt）。
  private var normalBody: some View {
    VStack(alignment: .leading, spacing: 6) {
      header
      GlassCard {
        VStack(spacing: 0) {
          ForEach(Array(snap.remainingTasks.prefix(4).enumerated()), id: \.offset) { _, task in
            TaskRow(snap: snap, task: task, height: 28)
          }
        }
        .padding(.horizontal, 8)
        .padding(.top, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .frame(height: 108, alignment: .topLeading)
        .bottomDissolve(active: snap.remainingTasks.count > 3, totalHeight: 108, fadeStart: 90)
      }
      Spacer(minLength: 0)
    }
  }

  private var runningBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      // 題名帯24（右の残り件数は統計帯と重複するので出さない。
      // 一時停止中は文字を書かず青い❚❚アイコンのみ＋タスク名。
      // アイコンは固定スロットで、状態が変わってもタスク名はズレない）
      HStack(spacing: 6) {
        TimerStateGlyph(paused: snap.timer.isPaused)
        OneLineTitle(
          material: snap.timer.materialText,
          content: snap.timer.contentText,
          size: 14,
          weight: .semibold
        )
        Spacer(minLength: 4)
      }
      .frame(height: 24)
      // 経過とボタンはタスク名と統計の間の領域で上下中央に置く。
      // 統計帯は下端へ寄せる（2026-12-09 本人指示）
      Spacer(minLength: 0)
      HStack(spacing: 8) {
        ElapsedLiveText(timer: snap.timer, size: 48)
        Spacer(minLength: 0)
        TimerControlPair(timer: snap.timer, size: 42)
      }
      .frame(height: 54)
      Spacer(minLength: 0)
      // 統計帯36（3列・細い縦罫、上に罫線）
      VStack(spacing: 0) {
        Rectangle()
          .fill(DashColor.slate.opacity(0.25))
          .frame(height: 1)
        HStack(spacing: 0) {
          statColumn(label: "残り", value: "\(snap.remainingCount)件")
          divider
          statColumn(label: "完了", value: "\(snap.doneCountValue)件")
          divider
          statColumn(label: "実績", value: snap.actualText(at: now) ?? "—")
        }
        .frame(height: 35)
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

  /// 全完了: 見出し20＋間隔6＋カード108（通常と同一ジオメトリ）。
  /// 左の実績ブロックはカード内で上下中央、右の完了リストは
  /// 高さ96（3行完全表示＋4行目を下端24ptで溶かす）
  private var allDoneBody: some View {
    VStack(alignment: .leading, spacing: 6) {
      allDoneHeader
      GlassCard {
        HStack(alignment: .center, spacing: 12) {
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
          DissolvingList(rows: snap.recentCompletedList, rowHeight: 24, maxRows: 4, visibleHeight: 96) { item in
            CompletedRow(item: item, showElapsed: false)
          }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .frame(height: 108)
      }
      Spacer(minLength: 0)
    }
  }

  private var emptyBody: some View {
    VStack(alignment: .leading, spacing: 6) {
      header
      // 空状態でもカードの位置・高さは通常と同一に固定する
      GlassCard {
        Text("タスクはありません")
          .font(.system(size: 13))
          .foregroundStyle(DashColor.slate)
          .padding(.horizontal, 12)
          .padding(.top, 10)
          .frame(maxWidth: .infinity, alignment: .leading)
          .frame(height: 108, alignment: .topLeading)
      }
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

  /// 見出しは全状態で高さ22に固定し、カード上端の位置を揃える
  /// （2026-12-09 本人指示）。統計を出すかは状態で変える
  private func header(showStats: Bool) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      Text("今日のタスク")
        .font(.system(size: 14, weight: .semibold))
        .foregroundStyle(DashColor.ink)
      Spacer(minLength: 4)
      if showStats {
        Text(snap.statsLine(at: now))
          .font(.system(size: 11.5).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .lineLimit(1)
          .minimumScaleFactor(0.8)
      }
    }
    .frame(height: 22)
  }

  private var header: some View { header(showStats: true) }

  /// 通常: 見出し22＋間隔16＋カード292。カード内280ptを
  /// 残り行34pt×最大6→完了済み（下端まで詰め、切れる場合は最後の30ptを
  /// フェード）→教材別実績→次の予定 の順で埋める（計測中と同じ予算配分）。
  private var normalBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: 16)
      GlassCard {
        cardContent(plan: normalPlan, inner: 280)
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .frame(height: 292, alignment: .topLeading)
      }
    }
  }

  private var normalPlan: CardPlan {
    makeCardPlan(inner: 280, remaining: snap.remainingTasks, baseHeight: { _ in 34 })
  }

  /// 計測中: 見出し22＋間隔16＋カード192＋間隔12＋タイマー帯88＝330
  private var runningBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: 16)
      GlassCard {
        cardContent(plan: runningPlan, inner: 180)
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .frame(height: 192, alignment: .topLeading)
      }
      Spacer().frame(height: 12)
      VStack(alignment: .leading, spacing: 6) {
        Rectangle()
          .fill(DashColor.slate.opacity(0.25))
          .frame(height: 1)
        HStack(spacing: 6) {
          // 一時停止中はタスク中と揃えて青い❚❚記号（灰色ポチ廃止）
          TimerStateGlyph(paused: snap.timer.isPaused, dotSize: 9)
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
    /// 完了済みリストの表示高さ（最後の行を下端で切る場合は行高×行数未満）
    var completedVisibleHeight: CGFloat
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
    var completedVisibleHeight: CGFloat = 0
    var completedTruncated = false
    // 完了済みは下端まで詰める。見出し16＋半行13pt以上あれば、
    // 最後の行をカード下端で切ってフェードで溶かす（予算埋め）
    if !completed.isEmpty, budget >= 16 + 13 {
      let listBudget = budget - 16
      let capacity = Int(ceil(listBudget / 26))
      completedRows = min(completed.count, capacity)
      completedTruncated = completed.count > completedRows || CGFloat(completedRows) * 26 > listBudget + 0.5
      completedVisibleHeight = completedTruncated ? listBudget : CGFloat(completedRows) * 26
      budget -= 16 + completedVisibleHeight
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
    // 余りの配分: 全項目が収まる場合だけ残り行を最大40ptまで伸ばす。
    // 切れている場合は表示高さが下端に一致しているので伸ばさない
    var rowHeight = baseRowHeight
    let remainingTruncated = remaining.count > shownRemaining.count
    if remainingTruncated, completedRows == 0, materialRows == 0, !showNext, !shownRemaining.isEmpty {
      // 残り行だけでカードを満たし、下端で切れる場合
      rowHeight = inner / CGFloat(shownRemaining.count)
      budget = 0
    } else if !completedTruncated, !shownRemaining.isEmpty, budget > 0 {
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
      completedRowHeight: 26,
      completedVisibleHeight: completedVisibleHeight,
      materialRows: materialRows,
      showNext: showNext,
      // 先頭行の位置は状態によらず固定する（余りは下端で受ける）
      topPad: 0
    )
  }

  @ViewBuilder
  private func remainingSection(_ plan: CardPlan) -> some View {
    let dissolve = plan.remainingTruncated && plan.completedRows == 0 && plan.materialRows == 0 && !plan.showNext
    let total = plan.rowHeight * CGFloat(plan.remaining.count)
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(plan.remaining.enumerated()), id: \.offset) { _, task in
        TaskRow(snap: snap, task: task, height: plan.rowHeight)
      }
    }
    .bottomDissolve(active: dissolve, totalHeight: total, fadeStart: total - plan.rowHeight)
  }

  @ViewBuilder
  private func completedSection(_ plan: CardPlan) -> some View {
    if plan.completedRows > 0 {
      sectionHeading("完了済み")
      DissolvingList(
        rows: snap.recentCompletedList,
        rowHeight: plan.completedRowHeight,
        maxRows: plan.completedRows,
        visibleHeight: plan.completedVisibleHeight
      ) { item in
        CompletedRow(item: item)
      }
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

  /// 全完了: 推奨モック通り（横長サマリー76pt＋リスト7行、教材別なし）。
  /// 右上の統計はサマリーと重複するので出さない。
  /// カード292＝上余白14＋サマリー76＋区切り12＋リスト182＋下余白8。
  /// 完了件数が少ない日は行高を最大40ptまで伸ばし、残りは中央寄せ
  private var allDoneBody: some View {
    let completed = snap.recentCompletedList
    let count = completed.count
    let rowHeight: CGFloat = count >= 7 ? 26 : min(40, 182 / CGFloat(max(count, 1)))
    let blockHeight = rowHeight * CGFloat(min(count, 7))
    let centerPad = max(0, (182 - blockHeight) / 2)
    return VStack(alignment: .leading, spacing: 0) {
      header(showStats: false)
      Spacer().frame(height: 16)
      GlassCard {
        VStack(alignment: .leading, spacing: 0) {
          HStack(alignment: .lastTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
              Text("今日の実績")
                .font(.system(size: 12))
                .foregroundStyle(DashColor.slate)
              if let actual = snap.actualText(at: now) {
                Text(actual)
                  .font(.system(size: 44, weight: .semibold).monospacedDigit())
                  .foregroundStyle(DashColor.ink)
              }
            }
            Spacer(minLength: 4)
            HStack(alignment: .firstTextBaseline, spacing: 2) {
              Text("\(snap.doneCountValue)")
                .font(.system(size: 20, weight: .bold).monospacedDigit())
                .foregroundStyle(DashColor.ink)
              Text("件完了")
                .font(.system(size: 12))
                .foregroundStyle(DashColor.slate)
            }
          }
          .frame(height: 76, alignment: .bottomLeading)
          Rectangle()
            .fill(DashColor.slate.opacity(0.25))
            .frame(height: 1)
            .padding(.vertical, 5.5)
          if centerPad > 0 { Spacer().frame(height: centerPad) }
          DissolvingList(
            rows: completed,
            rowHeight: rowHeight,
            maxRows: 7,
            visibleHeight: blockHeight
          ) { item in
            CompletedRow(item: item)
          }
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.top, 14)
        .padding(.bottom, 8)
        .frame(height: 292, alignment: .topLeading)
      }
    }
  }

  private var emptyBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      header(showStats: false)
      Spacer().frame(height: 16)
      GlassCard {
        Text("タスクはありません")
          .font(.system(size: 13))
          .foregroundStyle(DashColor.slate)
          .padding(.horizontal, 14)
          .padding(.vertical, 12)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
      .frame(height: 292)
    }
  }
}

// MARK: - 共通の行

/// タスク1行（チェック20・題名1行・▶24）。行全体がタップ判定。
/// チェックのスロット幅は完了行と共通（dashCheckSlotWidth）で
/// 縦中央軸を揃える。▶の判定幅はボタン径と同値にし、円の右端を
/// 完了行の実績時間の右端と揃える
struct TaskRow: View {
  var snap: DashSnapshot
  var task: DashSnapshot.Task
  var height: CGFloat = 30

  var body: some View {
    HStack(spacing: 2) {
      Button(intent: ToggleTaskIntent(taskID: task.id ?? "", done: true)) {
        SquareCheckBox(hitSize: height)
          .frame(width: dashCheckSlotWidth, height: height)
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
      TaskTimerControl(snap: snap, task: task, size: 24, hitHeight: height, hitWidth: 24)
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
        OneLineTitle(material: next.materialText, content: next.title, size: 12, color: .primary)
      }
      if snap.timer.isActive {
        HStack(spacing: 4) {
          if snap.timer.isPaused {
            PauseGlyph(color: .primary, barWidth: 3, barHeight: 10, gap: 2)
          } else {
            Image(systemName: "timer")
              .font(.system(size: 10))
          }
          if snap.timer.isPaused {
            Text(formatElapsed(snap.timer.accumulatedMsValue / 1000))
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
