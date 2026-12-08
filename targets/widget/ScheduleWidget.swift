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
    let now = Date()
    let snap = DashSnapshot.load()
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
    completion(Timeline(entries: Array(entries), policy: .after(midnight.addingTimeInterval(3600))))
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
    if let snap = entry.snapshot, !snap.isStale(on: entry.date) {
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
    } else if entry.snapshot != nil {
      // 古いスナップショット: 行は残さず更新を促す（予定大の stale 帯は
      // スナップショット自体が古い場合に大だけ出す。下の Large 側で扱う）
      DashStaleView(message: "今日の予定を表示します")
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

  var body: some View {
    HStack(spacing: 4) {
      // 開始列36 + 終了列36（右端揃え）
      HStack(spacing: 2) {
        if event.allDay {
          Spacer(minLength: 0)
          Text(tomorrowLabel ? "明日" : "終日")
            .font(.system(size: 11).monospacedDigit())
            .foregroundStyle(timeColor)
            .frame(width: 74, alignment: .trailing)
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
    HStack(spacing: 4) {
      HStack(spacing: 2) {
        Spacer(minLength: 0)
        Text(text)
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(width: 74, alignment: .trailing)
      }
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

  private func nextBody(_ next: DashSnapshot.Event) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 4) {
        if next.isOngoing(at: now) {
          Circle()
            .fill(DashColor.blue)
            .frame(width: 7, height: 7)
          Text("進行中")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(DashColor.blue)
          Spacer(minLength: 4)
          if let end = next.endDate {
            Text("残り\(max(0, Int(end.timeIntervalSince(now) / 60)))分")
              .font(.system(size: 11).monospacedDigit())
              .foregroundStyle(DashColor.slate)
          }
        } else {
          Text("次の予定")
            .font(.system(size: 11))
            .foregroundStyle(DashColor.slate)
          Spacer(minLength: 4)
          if let start = next.startDate {
            Text(start.timeIntervalSince(now) <= 6 * 3600 ? relativeText(from: now, to: start) : "今日")
              .font(.system(size: 11).monospacedDigit())
              .foregroundStyle(DashColor.slate)
          }
        }
      }
      .frame(height: 16)
      // 時刻とイベント名は4pt間隔の1ブロック。余白はブロックの
      // 外側（見出しとの間と区切り線の手前）で吸収する。時刻は墨色。
      Spacer(minLength: 5)
      VStack(alignment: .leading, spacing: 4) {
        if let start = next.startDate, let end = next.endDate {
          Text("\(DashSnapshot.hhmm(start))–\(DashSnapshot.hhmm(end))")
            .font(.system(size: 16, weight: .semibold).monospacedDigit())
            .foregroundStyle(DashColor.ink)
            .frame(height: 18, alignment: .leading)
        }
        Text(next.title)
          .font(.system(size: 18, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .lineLimit(2)
          .minimumScaleFactor(0.8)
      }
      Spacer(minLength: 6)
      Rectangle()
        .fill(DashColor.slate.opacity(0.25))
        .frame(height: 1)
        .padding(.vertical, 4)
      bottomRows
      Spacer(minLength: 0)
    }
  }

  /// 下段2行（2件目の予定→終日。終日が無ければ3件目）
  private var bottomRows: some View {
    let timed = snap.upcomingTimedEvents(at: now)
    var rows: [DashSnapshot.Event] = []
    if timed.count > 1 { rows.append(timed[1]) }
    if let allDay = snap.allDayEvents.first {
      rows.append(allDay)
    } else if timed.count > 2 {
      rows.append(timed[2])
    }
    return VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(rows.prefix(2).enumerated()), id: \.offset) { _, event in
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
        .frame(height: 17)
      }
    }
    .frame(height: 40, alignment: .topLeading)
  }

  private func allDayBody(_ allDay: DashSnapshot.Event) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 4) {
        Text("次の予定")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
        Spacer(minLength: 4)
        Text("今日")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
      }
      .frame(height: 16)
      Spacer(minLength: 5)
      VStack(alignment: .leading, spacing: 4) {
        Text("終日")
          .font(.system(size: 16, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .frame(height: 18, alignment: .leading)
        Text(allDay.title)
          .font(.system(size: 18, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .lineLimit(2)
          .minimumScaleFactor(0.8)
      }
      Spacer(minLength: 6)
      Spacer(minLength: 0)
    }
  }

  private var tomorrowBody: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 4) {
        Text("明日の予定")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(DashColor.vermilion)
        Spacer(minLength: 4)
        Text(DashSnapshot.monthDayText(snap.tomorrowDate(at: now)))
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
      }
      .frame(height: 16)
      if let first = snap.tomorrowRows.first {
        Spacer(minLength: 5)
        VStack(alignment: .leading, spacing: 4) {
          if first.allDay {
            Text("終日")
              .font(.system(size: 16, weight: .semibold))
              .foregroundStyle(DashColor.ink)
              .frame(height: 18, alignment: .leading)
          } else if let start = first.startDate, let end = first.endDate {
            Text("\(DashSnapshot.hhmm(start))–\(DashSnapshot.hhmm(end))")
              .font(.system(size: 16, weight: .semibold).monospacedDigit())
              .foregroundStyle(DashColor.ink)
              .frame(height: 18, alignment: .leading)
          }
          Text(first.title)
            .font(.system(size: 18, weight: .semibold))
            .foregroundStyle(DashColor.ink)
            .lineLimit(2)
            .minimumScaleFactor(0.8)
        }
        Spacer(minLength: 6)
        Rectangle()
          .fill(DashColor.slate.opacity(0.25))
          .frame(height: 1)
          .padding(.vertical, 4)
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(snap.tomorrowRows.dropFirst().prefix(2).enumerated()), id: \.offset) { _, event in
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
            .frame(height: 17)
          }
        }
      } else {
        Spacer(minLength: 0)
        Text("予定はありません")
          .font(.system(size: 13))
          .foregroundStyle(DashColor.slate)
      }
      Spacer(minLength: 0)
    }
  }

  private var emptyBody: some View {
    VStack(spacing: 0) {
      Spacer(minLength: 0)
      Text("予定はありません")
        .font(.system(size: 13))
        .foregroundStyle(DashColor.slate)
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity)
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

  /// 今日の行（終日→時刻順）をガラスカードに入れる。余りは
  /// 「明日」ラベル行＋明日の行で埋める（合計5行、行22pt・上寄せ。
  /// 見出し16＋間隔2＋カード116＝内側134ptに収める）
  private var todayRowsBody: some View {
    let todayRows = snap.allDayEvents + snap.upcomingTimedEvents(at: now)
    let shownToday = Array(todayRows.prefix(5))
    let slots = 5 - shownToday.count
    let peek = slots > 1 ? Array(snap.tomorrowRows.prefix(slots - 1)) : []
    return GlassCard {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(shownToday.enumerated()), id: \.offset) { _, event in
          ScheduleRowView(event: event, now: now, height: 22)
        }
        if !peek.isEmpty {
          TomorrowLabelRow(height: 22)
          ForEach(Array(peek.enumerated()), id: \.offset) { _, event in
            ScheduleRowView(event: event, now: now, height: 22, dimmed: true)
          }
        }
      }
      .padding(.bottom, 3)
      .bottomDissolve(active: todayRows.count > 5, totalHeight: 113)
      .padding(.horizontal, 10)
      .padding(.top, 3)
    }
    .padding(.top, 2)
  }

  private var tomorrowRowsBody: some View {
    GlassCard {
      VStack(alignment: .leading, spacing: 0) {
        if snap.tomorrowRows.isEmpty {
          Text("予定はありません")
            .font(.system(size: 13))
            .foregroundStyle(DashColor.slate)
            .frame(height: 22)
        } else {
          ForEach(Array(snap.tomorrowRows.prefix(5).enumerated()), id: \.offset) { _, event in
            ScheduleRowView(event: event, now: now, height: 22)
          }
        }
      }
      .padding(.bottom, 3)
      .bottomDissolve(active: snap.tomorrowRows.count > 5, totalHeight: 113)
      .padding(.horizontal, 10)
      .padding(.top, 3)
    }
    .padding(.top, 2)
  }
}

// MARK: - 大（行24pt・予定中と同じ密度で埋める）

struct ScheduleLargeView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      header
      Spacer().frame(height: snap.isStale(on: now) ? 2 : 8)
      GlassCard {
        VStack(alignment: .leading, spacing: 0) {
          rowsBody
        }
        .padding(.horizontal, 10)
        .padding(.top, 6)
        .frame(height: 276, alignment: .topLeading)
      }
      if snap.isStale(on: now) {
        staleBand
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
    .frame(height: 24)
  }

  /// 行24ptで11行分を埋める（予定中と同じ密度。大きな空白は作らない）。
  /// 今日の行→「明日」ラベル＋明日の行→「明後日」ラベル＋明後日の行。
  /// 終日は最大3行。ラベルは終了列の右端に置く。
  private enum DisplayItem {
    case event(DashSnapshot.Event, dimmed: Bool)
    case label(String)
  }

  private var displayItems: [DisplayItem] {
    let capacity = 11
    var items: [DisplayItem] = []
    func appendPeek(_ rows: [DashSnapshot.Event], label: String) {
      let slots = capacity - items.count
      guard slots > 1 else { return }
      let peek = Array(rows.prefix(slots - 1))
      guard !peek.isEmpty else { return }
      items.append(.label(label))
      for event in peek { items.append(.event(event, dimmed: true)) }
    }
    if snap.todayScheduleFinished(at: now) {
      for event in snap.tomorrowRows.prefix(capacity) {
        items.append(.event(event, dimmed: false))
      }
      appendPeek(snap.dayAfterRows, label: "明後日")
    } else {
      let todayRows = Array(snap.allDayEvents.prefix(3)) + snap.upcomingTimedEvents(at: now)
      for event in todayRows.prefix(capacity) {
        items.append(.event(event, dimmed: false))
      }
      appendPeek(snap.tomorrowRows, label: "明日")
      appendPeek(snap.dayAfterRows, label: "明後日")
    }
    return items
  }

  @ViewBuilder
  private var rowsBody: some View {
    let items = displayItems
    if items.isEmpty {
      emptyText
    } else {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
          displayRow(item)
        }
      }
      .padding(.bottom, 6)
      .bottomDissolve(active: isTruncated, totalHeight: 270)
    }
  }

  /// 容量11行を超えて切れているか
  private var isTruncated: Bool {
    if snap.todayScheduleFinished(at: now) {
      return snap.tomorrowRows.count > 11
    }
    let todayCount = min(3, snap.allDayEvents.count) + snap.upcomingTimedEvents(at: now).count
    return todayCount > 11
  }

  @ViewBuilder
  private func displayRow(_ item: DisplayItem) -> some View {
    switch item {
    case .event(let event, let dimmed):
      ScheduleRowView(event: event, now: now, height: 24, dimmed: dimmed)
    case .label(let text):
      TomorrowLabelRow(height: 24, text: text)
    }
  }

  private var emptyText: some View {
    Text("予定はありません")
      .font(.system(size: 13))
      .foregroundStyle(DashColor.slate)
      .frame(height: 24)
  }

  private var staleBand: some View {
    HStack(spacing: 4) {
      Image(systemName: "arrow.clockwise")
        .font(.system(size: 10))
      Text("最新に更新できていません \(DashSnapshot.hhmm(Date(timeIntervalSince1970: snap.updatedAtEpochMs / 1000)))時点")
        .font(.system(size: 11).monospacedDigit())
      Spacer(minLength: 0)
    }
    .foregroundStyle(DashColor.slate)
    .frame(height: 22)
    .padding(.top, 6)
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
