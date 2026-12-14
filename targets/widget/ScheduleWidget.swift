import SwiftUI
import WidgetKit

// 今日の予定ウィジェット（Phase 48 で最終仕様 v2 へ全面改訂）。
// 終わった予定は出さない。時刻は 0 埋め tabular で開始・終了の2列の
// 右端を揃え、「終日」「明日」は終了列の右端に置く。進行中は青のみで示す
// （大きさ・太さは全行同じ）。余りは明日の予定をのぞかせる。
// 今日が終わったら明日画面（見出しは朱）。タップでカレンダータブへ。

struct ScheduleEntry: TimelineEntry {
  var date: Date
  var snapshot: DashSnapshot?
}

struct ScheduleProvider: TimelineProvider {
  func placeholder(in context: Context) -> ScheduleEntry {
    ScheduleEntry(date: Date(), snapshot: DashSnapshot.sample())
  }

  func getSnapshot(in context: Context, completion: @escaping (ScheduleEntry) -> Void) {
    if context.isPreview {
      completion(ScheduleEntry(date: Date(), snapshot: DashSnapshot.sample()))
      return
    }
    completion(ScheduleEntry(date: Date(), snapshot: DashSnapshot.load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleEntry>) -> Void) {
    // 即時描画: スナップショットを即返し、送信・サーバー寄せは裏で
    Task {
      await WidgetActionStore.flushQueue()
      _ = await WidgetServer.loadForDisplay()
      WidgetCenter.shared.reloadAllTimelines()
    }
    let snap = DashSnapshot.load()
    let now = Date()
      let midnight = DashSnapshot.nextMidnightJst(after: now)
    var dates: [Date] = [now]
    if let snap {
      // 予定の開始・終了境界で切り替え、アプリを開かなくても繰り上がる
      for event in snap.todaysEvents + snap.tomorrowsEvents where !event.allDay {
        if let start = event.startDate, start > now, start < midnight.addingTimeInterval(86400) {
          dates.append(start)
        }
        if let end = event.endDate, end > now, end < midnight.addingTimeInterval(86400) {
          dates.append(end)
        }
      }
    }
      dates.append(midnight)
      let entries = dates.sorted().prefix(32).map { ScheduleEntry(date: $0, snapshot: snap) }
      // アプリ側のリロードが届かなくても30分で取り直せるよう、ポリシーは短くする
    completion(Timeline(entries: Array(entries), policy: .after(now.addingTimeInterval(1800))))
  }
}

struct DashScheduleWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "work.shirakatahidenobu.musedash.schedule", provider: ScheduleProvider()) { entry in
      ScheduleWidgetView(entry: entry)
    }
    .configurationDisplayName("今日の予定")
    .description("今日の予定と次の予定までの時間を表示します")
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

struct ScheduleWidgetView: View {
  @Environment(\.widgetFamily) private var envFamily
  var entry: ScheduleEntry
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
    if let snap = entry.snapshot {
      if snap.isStale(on: entry.date) {
        // 古いスナップショット: 大だけ行を残して下端の帯で知らせ、
        // 他は更新案内を出す
        if family == .systemLarge {
          ScheduleLargeView(snap: snap, now: entry.date)
        } else {
          DashStaleView(message: "今日の予定を表示します")
        }
      } else {
        switch family {
        case .systemMedium:
          ScheduleMediumView(snap: snap, now: entry.date)
        case .systemLarge:
          ScheduleLargeView(snap: snap, now: entry.date)
        case .accessoryRectangular:
          ScheduleRectangularView(snap: snap, now: entry.date)
        case .accessoryCircular:
          ScheduleCircularView(snap: snap, now: entry.date)
        case .accessoryInline:
          Text(inlineText(snap))
        default:
          ScheduleSmallView(snap: snap, now: entry.date)
        }
      }
    } else {
      DashStaleView(message: "今日の予定を表示します")
    }
  }

  private func inlineText(_ snap: DashSnapshot) -> String {
    if let next = snap.nextEvent(at: entry.date), let start = next.startDate, let end = next.endDate {
      return "\(DashSnapshot.hhmm(start))–\(DashSnapshot.hhmm(end)) \(next.title)"
    }
    if let allDay = snap.allDayEvents.first {
      return "終日 \(allDay.title)"
    }
    if let tomorrow = snap.tomorrowRows.first, let start = tomorrow.startDate {
      return "明日 \(DashSnapshot.hhmm(start)) \(tomorrow.title)"
    }
    return "予定はありません"
  }
}

// MARK: - 共通部品

/// 相対時刻の短い表記（「あと58分」「あと2時間」「あと2時間30分」）
func relativeText(from now: Date, to target: Date) -> String {
  let minutes = max(0, Int(target.timeIntervalSince(now) / 60))
  if minutes < 60 { return "あと\(minutes)分" }
  let h = minutes / 60
  let m = minutes % 60
  return m == 0 ? "あと\(h)時間" : "あと\(h)時間\(m)分"
}

/// 予定1行。開始・終了は36ptずつの2列で右端を揃え、終日・明日は
/// 終了列の右端に置く。時刻は常に墨色（薄色は明日の行のみ）。
/// 進行中は題名だけ青にする。全行同じ大きさ・太さ。
struct ScheduleRowView: View {
  var event: DashSnapshot.Event
  var now: Date
  var height: CGFloat = 22
  var dimmed: Bool = false
  var tomorrowLabel: Bool = false

  private var ongoing: Bool { event.isOngoing(at: now) && !dimmed && !event.allDay }

  private var timeColor: Color {
    dimmed ? DashColor.slate : DashColor.ink
  }

  private var titleColor: Color {
    ongoing ? DashColor.blue : timeColor
  }

  /// 時刻列の合計幅（開始36＋区切り8＋終了36）。終日・明日ラベルも
  /// この幅の右端に揃え、全行で題名の開始位置を固定する
  static let timeColumnWidth: CGFloat = 80

  var body: some View {
    HStack(spacing: 6) {
      // 開始列36 + 終了列36（右端揃え）
      HStack(spacing: 2) {
        if event.allDay {
          Text(tomorrowLabel ? "明日" : "終日")
            .font(.system(size: 11).monospacedDigit())
            .foregroundStyle(timeColor)
            .frame(width: Self.timeColumnWidth, alignment: .trailing)
        } else if let start = event.startDate, let end = event.endDate {
          Text(DashSnapshot.hhmm(start))
            .frame(width: 36, alignment: .trailing)
          Text("–")
            .frame(width: 8, alignment: .center)
          Text(DashSnapshot.hhmm(end))
            .frame(width: 36, alignment: .trailing)
        }
      }
      .font(.system(size: 11).monospacedDigit())
      .foregroundStyle(timeColor)
      .frame(width: Self.timeColumnWidth, alignment: .trailing)
      Text(event.title)
        .font(.system(size: 12))
        .foregroundStyle(titleColor)
        .lineLimit(1)
        .minimumScaleFactor(0.75)
      Spacer(minLength: 0)
    }
    .frame(height: height)
  }
}

/// 「明日」のラベル行（終日と同じく終了列の右端に置く。日付入り見出しは作らない）
struct TomorrowLabelRow: View {
  var height: CGFloat = 22
  var text: String = "明日"

  var body: some View {
    HStack(spacing: 6) {
      Text(text)
        .font(.system(size: 11).monospacedDigit())
        .foregroundStyle(DashColor.slate)
        .frame(width: ScheduleRowView.timeColumnWidth, alignment: .trailing)
      Spacer(minLength: 0)
    }
    .frame(height: height)
  }
}

// MARK: - 小（次の予定を主役に）

struct ScheduleSmallView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    Group {
      if snap.todayScheduleFinished(at: now) {
        tomorrowBody
      } else if let next = snap.nextEvent(at: now) {
        nextBody(next)
      } else if let allDay = snap.allDayEvents.first {
        allDayBody(allDay)
      } else {
        emptyBody
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://calendar"))
  }

  /// 固定ジオメトリ（内側130）: 見出し16＋間隔4＋主役ブロック66
  /// （時刻18＋間隔4＋題名最大44）＋区切り9＋下段35。
  /// 区切り線と題名の位置は状態によらず固定する
  private func scaffold<Header: View, Block: View, Bottom: View>(
    @ViewBuilder header: () -> Header,
    @ViewBuilder block: () -> Block,
    @ViewBuilder bottom: () -> Bottom
  ) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      header()
        .frame(height: 16)
      Spacer().frame(height: 4)
      block()
        .frame(height: 66, alignment: .topLeading)
      Rectangle()
        .fill(DashColor.slate.opacity(0.25))
        .frame(height: 1)
        .padding(.vertical, 4)
      bottom()
        .frame(height: 35, alignment: .topLeading)
    }
  }

  /// 時刻＋題名の1ブロック（間隔4pt。余白はブロック外側の固定帯で吸収）
  private func heroBlock(timeText: String, title: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(timeText)
        .font(.system(size: 16, weight: .semibold).monospacedDigit())
        .foregroundStyle(DashColor.ink)
        .frame(height: 18, alignment: .leading)
      Text(title)
        .font(.system(size: 18, weight: .semibold))
        .foregroundStyle(DashColor.ink)
        .lineLimit(2)
        .minimumScaleFactor(0.8)
    }
  }

  /// 下段の予定行（行15pt）。2行分を超える場合は3行目を下端で
  /// 切ってぼかしB（フェードのみ）で溶かす（開始は2行目の直後＝30pt）
  private func bottomList(_ rows: [DashSnapshot.Event]) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(rows.prefix(3).enumerated()), id: \.offset) { _, event in
        HStack(spacing: 6) {
          Text(event.allDay ? "終日" : (event.startDate.map(DashSnapshot.hhmm) ?? ""))
            .font(.system(size: 11).monospacedDigit())
            .foregroundStyle(DashColor.slate)
            .frame(width: 38, alignment: .trailing)
          Text(event.title)
            .font(.system(size: 12))
            .foregroundStyle(DashColor.ink)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
          Spacer(minLength: 0)
        }
        .frame(height: 15)
      }
    }
    .bottomDissolve(active: rows.count > 2, totalHeight: 35, fadeStart: 30)
  }

  /// 基本表示は「次の予定」。進行中・残り時間は表示せず、
  /// 右上は日付だけにする（2026-12-09 本人指示）
  private func nextBody(_ next: DashSnapshot.Event) -> some View {
    scaffold {
      HStack(alignment: .center, spacing: 4) {
        Text("次の予定")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .leading)
        Spacer(minLength: 4)
        Text(DashSnapshot.slashDateText(now))
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .trailing)
      }
    } block: {
      heroBlock(
        timeText: (next.startDate != nil && next.endDate != nil)
          ? "\(DashSnapshot.hhmm(next.startDate!))–\(DashSnapshot.hhmm(next.endDate!))"
          : "",
        title: next.title
      )
    } bottom: {
      bottomList(Array(snap.upcomingTimedEvents(at: now).dropFirst()) + snap.allDayEvents)
    }
  }

  private func allDayBody(_ allDay: DashSnapshot.Event) -> some View {
    scaffold {
      HStack(alignment: .center, spacing: 4) {
        Text("次の予定")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .leading)
        Spacer(minLength: 4)
        Text(DashSnapshot.slashDateText(now))
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .trailing)
      }
    } block: {
      heroBlock(timeText: "終日", title: allDay.title)
    } bottom: {
      bottomList(Array(snap.allDayEvents.dropFirst()))
    }
  }

  private var tomorrowBody: some View {
    scaffold {
      HStack(alignment: .center, spacing: 4) {
        Text("明日の予定")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(DashColor.vermilion)
          .frame(height: 16, alignment: .leading)
        Spacer(minLength: 4)
        Text(DashSnapshot.slashDateText(snap.tomorrowDate(at: now)))
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .trailing)
      }
    } block: {
      if let first = snap.tomorrowRows.first {
        heroBlock(
          timeText: first.allDay
            ? "終日"
            : ((first.startDate != nil && first.endDate != nil)
              ? "\(DashSnapshot.hhmm(first.startDate!))–\(DashSnapshot.hhmm(first.endDate!))"
              : ""),
          title: first.title
        )
      } else {
        emptyHeroText
      }
    } bottom: {
      bottomList(Array(snap.tomorrowRows.dropFirst()))
    }
  }

  /// 空状態の主役位置（題名の開始位置に揃える）
  private var emptyHeroText: some View {
    VStack(alignment: .leading, spacing: 0) {
      Spacer().frame(height: 22)
      Text("予定はありません")
        .font(.system(size: 13))
        .foregroundStyle(DashColor.slate)
    }
  }

  private var emptyBody: some View {
    scaffold {
      HStack(alignment: .center, spacing: 4) {
        Text("次の予定")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .leading)
        Spacer(minLength: 4)
        Text(DashSnapshot.slashDateText(now))
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(height: 16, alignment: .trailing)
      }
    } block: {
      emptyHeroText
    } bottom: {
      bottomList([])
    }
  }
}

// MARK: - 中

struct ScheduleMediumView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      if snap.todayScheduleFinished(at: now) {
        tomorrowRowsBody
      } else {
        todayRowsBody
      }
      Spacer(minLength: 0)
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://calendar"))
  }

  private var header: some View {
    HStack(spacing: 6) {
      if snap.todayScheduleFinished(at: now) {
        Text("明日の予定")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.vermilion)
        Spacer(minLength: 4)
        Text(DashSnapshot.monthDayText(snap.tomorrowDate(at: now)))
          .font(.system(size: 11.5).monospacedDigit())
          .foregroundStyle(DashColor.slate)
      } else {
        Text("今日の予定")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.ink)
        Spacer(minLength: 4)
        Text(DashSnapshot.monthDayText(now))
          .font(.system(size: 11.5).monospacedDigit())
          .foregroundStyle(DashColor.slate)
      }
    }
    .frame(height: 16)
  }

  /// 行リストをカード（高さ116）へ収める共通形。
  /// 内訳: 上余白8＋4行×24＝104 まで完全表示し、5行目を下端12ptで
  /// 溶かす（116＝8＋96＋12）。空状態でもカードは全幅・同高さで出す。
  private func rowsCard(rows: [ScheduleDisplayRow], fadeActive: Bool) -> some View {
    GlassCard {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(rows.prefix(5).enumerated()), id: \.offset) { _, row in
          scheduleDisplayRow(row, height: 24, now: now)
        }
      }
      .padding(.horizontal, 10)
      .padding(.top, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
      .frame(height: 116, alignment: .topLeading)
      .bottomDissolve(active: fadeActive, totalHeight: 116, fadeStart: 104)
    }
    .padding(.top, 2)
  }

  /// 今日の行（終日→時刻順）をガラスカードに入れる。4行完全表示＋
  /// 5行目（今日の続き、または「明日」先行表示）を下端で溶かす。
  /// 見出し16＋間隔2＋カード116＝内側134ptに収める
  private var todayRowsBody: some View {
    let todayRows = Array(snap.allDayEvents.prefix(3)) + snap.upcomingTimedEvents(at: now)
    var rows: [ScheduleDisplayRow] = []
    if todayRows.count >= 5 {
      rows = todayRows.prefix(5).map { .event($0, dimmed: false) }
    } else {
      rows = todayRows.map { .event($0, dimmed: false) }
      let slots = 5 - rows.count
      if slots >= 2 {
        let peek = Array(snap.tomorrowRows.prefix(slots - 1))
        if !peek.isEmpty {
          rows.append(.label("明日"))
          rows.append(contentsOf: peek.map { .event($0, dimmed: true) })
        }
      }
    }
    if rows.isEmpty {
      rows = [.empty]
    }
    return rowsCard(rows: rows, fadeActive: rows.count == 5)
  }

  private var tomorrowRowsBody: some View {
    let rows: [ScheduleDisplayRow] = snap.tomorrowRows.isEmpty
      ? [.empty]
      : snap.tomorrowRows.prefix(5).map { .event($0, dimmed: false) }
    return rowsCard(rows: rows, fadeActive: rows.count == 5)
  }
}

/// 予定リストの表示行（中・大で共通）
enum ScheduleDisplayRow {
  case event(DashSnapshot.Event, dimmed: Bool)
  case label(String)
  case empty
}

@ViewBuilder
func scheduleDisplayRow(_ row: ScheduleDisplayRow, height: CGFloat, now: Date) -> some View {
  switch row {
  case .event(let event, let dimmed):
    ScheduleRowView(event: event, now: now, height: height, dimmed: dimmed)
  case .label(let text):
    TomorrowLabelRow(height: height, text: text)
  case .empty:
    Text("予定はありません")
      .font(.system(size: 13))
      .foregroundStyle(DashColor.slate)
      .frame(height: height)
  }
}

// MARK: - 大（行24pt・予定中と同じ密度で埋める）

struct ScheduleLargeView: View {
  var snap: DashSnapshot
  var now: Date

  /// 通常: 見出し22＋間隔8＋カード300（12行完全表示×24＋上余白6＋下余白6、
  /// 切れる場合は13行目を下端12ptで溶かす）＝330。
  /// stale: カード262（10行）＋間隔12＋帯26
  private var fullCapacity: Int { snap.isStale(on: now) ? 10 : 12 }
  private var renderLimit: Int { fullCapacity + 1 }
  private var cardHeight: CGFloat { snap.isStale(on: now) ? 262 : 300 }
  private var fadeActive: Bool { displayItems.count > fullCapacity }
  /// 先頭行の位置は切れるかどうか・stale かによらず固定する
  private var topPad: CGFloat { 4 }
  private var fadeStart: CGFloat { topPad + CGFloat(fullCapacity) * 24 }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: 8)
      GlassCard {
        rowsBody
          .padding(.horizontal, 10)
          .padding(.top, topPad)
          .frame(maxWidth: .infinity, alignment: .leading)
          .frame(height: cardHeight, alignment: .topLeading)
          .bottomDissolve(active: fadeActive, totalHeight: cardHeight, fadeStart: fadeStart)
      }
      if snap.isStale(on: now) {
        Spacer().frame(height: 12)
        staleBand
      }
      Spacer(minLength: 0)
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://calendar"))
  }

  private var header: some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      if snap.todayScheduleFinished(at: now) {
        Text("明日の予定")
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(DashColor.vermilion)
        Spacer(minLength: 4)
        Text(DashSnapshot.monthDayText(snap.tomorrowDate(at: now)))
          .font(.system(size: 11.5).monospacedDigit())
          .foregroundStyle(DashColor.slate)
      } else {
        Text("今日の予定")
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(DashColor.ink)
        Spacer(minLength: 4)
        Text(DashSnapshot.monthDayText(now))
          .font(.system(size: 11.5).monospacedDigit())
          .foregroundStyle(DashColor.slate)
      }
    }
    .frame(height: 22)
  }

  /// 行24ptで容量分を埋める（予定中と同じ密度。大きな空白は作らない）。
  /// 今日の行→「明日」ラベル＋明日の行→「明後日」ラベル＋明後日の行。
  /// 終日は最大3行。ラベルは終了列の右端に置く。
  private var displayItems: [ScheduleDisplayRow] {
    var items: [ScheduleDisplayRow] = []
    func appendPeek(_ rows: [DashSnapshot.Event], label: String) {
      let slots = renderLimit - items.count
      guard slots > 1 else { return }
      let peek = Array(rows.prefix(slots - 1))
      guard !peek.isEmpty else { return }
      items.append(.label(label))
      for event in peek { items.append(.event(event, dimmed: true)) }
    }
    if snap.todayScheduleFinished(at: now) {
      for event in snap.tomorrowRows.prefix(renderLimit) {
        items.append(.event(event, dimmed: false))
      }
      appendPeek(snap.dayAfterRows, label: "明後日")
    } else {
      let todayRows = Array(snap.allDayEvents.prefix(3)) + snap.upcomingTimedEvents(at: now)
      for event in todayRows.prefix(renderLimit) {
        items.append(.event(event, dimmed: false))
      }
      appendPeek(snap.tomorrowRows, label: "明日")
      appendPeek(snap.dayAfterRows, label: "明後日")
    }
    return items.isEmpty ? [.empty] : items
  }

  private var rowsBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(displayItems.enumerated()), id: \.offset) { _, item in
        scheduleDisplayRow(item, height: 24, now: now)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// stale の帯（カード下端の全幅帯。文字11ptスレート、上下余白6pt、
  /// 左端はカード内容と揃える）
  private var staleBand: some View {
    HStack(spacing: 4) {
      Image(systemName: "arrow.clockwise")
        .font(.system(size: 10))
      Text("最新に更新できていません \(DashSnapshot.hhmm(Date(timeIntervalSince1970: snap.updatedAtEpochMs / 1000)))時点")
        .font(.system(size: 11).monospacedDigit())
      Spacer(minLength: 0)
    }
    .foregroundStyle(DashColor.slate)
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .frame(maxWidth: .infinity, alignment: .leading)
    .frame(height: 26)
    .background(
      RoundedRectangle(cornerRadius: 10)
        .fill(DashColor.glassFill)
        .overlay(
          RoundedRectangle(cornerRadius: 10)
            .strokeBorder(DashColor.glassBorder, lineWidth: 1)
        )
    )
  }
}

// MARK: - ロック画面

struct ScheduleRectangularView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let next = snap.nextEvent(at: now), let start = next.startDate, let end = next.endDate {
        HStack(spacing: 4) {
          Text("\(DashSnapshot.hhmm(start))–\(DashSnapshot.hhmm(end))")
            .font(.system(size: 12, weight: next.isOngoing(at: now) ? .bold : .regular).monospacedDigit())
          Text(next.isOngoing(at: now) ? "進行中" : relativeText(from: now, to: start))
            .font(.system(size: 11))
        }
        Text(next.title)
          .font(.system(size: 12.5))
          .lineLimit(1)
        if let allDay = snap.allDayEvents.first {
          Text("終日 \(allDay.title)")
            .font(.system(size: 11))
            .lineLimit(1)
        }
      } else if let allDay = snap.allDayEvents.first {
        Text("終日")
          .font(.system(size: 12, weight: .semibold))
        Text(allDay.title)
          .font(.system(size: 12.5))
          .lineLimit(1)
      } else if let tomorrow = snap.tomorrowRows.first, let start = tomorrow.startDate {
        Text("明日 \(DashSnapshot.hhmm(start))")
          .font(.system(size: 12, weight: .semibold).monospacedDigit())
        Text(tomorrow.title)
          .font(.system(size: 12.5))
          .lineLimit(1)
      } else {
        Text("予定はありません")
          .font(.system(size: 12))
      }
    }
    .padding(6)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .widgetURL(URL(string: "musedash://calendar"))
  }
}

struct ScheduleCircularView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(spacing: 0) {
      if let next = snap.nextEvent(at: now), let start = next.startDate {
        Text(DashSnapshot.hhmm(start))
          .font(.system(size: 18, weight: .semibold).monospacedDigit())
        Text(next.isOngoing(at: now) ? "終了" : "次")
          .font(.system(size: 9))
      } else if let tomorrow = snap.tomorrowRows.first, let start = tomorrow.startDate {
        Text(DashSnapshot.hhmm(start))
          .font(.system(size: 18, weight: .semibold).monospacedDigit())
        Text("明日")
          .font(.system(size: 9))
      } else {
        Image(systemName: "calendar")
          .font(.system(size: 18))
        Text("なし")
          .font(.system(size: 9))
      }
    }
    .widgetURL(URL(string: "musedash://calendar"))
  }
}
