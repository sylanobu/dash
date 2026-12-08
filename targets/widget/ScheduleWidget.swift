import SwiftUI
import WidgetKit

// Phase 46: 今日の予定ウィジェット。
// データはアプリが App Group へ書いたスナップショットの events
// （生活ブロック＝計画カレンダーはアプリ側で除外済み）。
// タイムラインは各予定の開始・終了境界で切り替え、アプリを開かなくても
// 「次の予定」が繰り上がる。終了した予定は表示時刻基準で落とす。
// タップでカレンダータブ（musedash://calendar）へ。

struct ScheduleEntry: TimelineEntry {
  var date: Date
  var snapshot: DashSnapshot?
}

struct ScheduleProvider: TimelineProvider {
  func placeholder(in context: Context) -> ScheduleEntry {
    ScheduleEntry(date: Date(), snapshot: nil)
  }

  func getSnapshot(in context: Context, completion: @escaping (ScheduleEntry) -> Void) {
    completion(ScheduleEntry(date: Date(), snapshot: DashSnapshot.load()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<ScheduleEntry>) -> Void) {
    let now = Date()
    let snap = DashSnapshot.load()
    let midnight = DashSnapshot.nextMidnightJst(after: now)
    var dates: [Date] = [now]
    if let snap {
      for event in snap.todaysEvents where !event.allDay {
        if let start = event.startDate, start > now, start < midnight {
          dates.append(start)
        }
        if let end = event.endDate, end > now, end < midnight {
          dates.append(end)
        }
      }
    }
    dates.append(midnight)
    let entries = dates.sorted().prefix(24).map { ScheduleEntry(date: $0, snapshot: snap) }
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
  @Environment(\.widgetFamily) private var family
  var entry: ScheduleEntry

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
    } else {
      ScheduleStaleView()
    }
  }

  private func inlineText(_ snap: DashSnapshot) -> String {
    guard let next = snap.nextEvent(at: entry.date), let start = next.startDate else {
      return snap.allDayEvents.isEmpty ? "今日の予定なし" : "終日 \(snap.allDayEvents[0].title)"
    }
    return "次 \(DashSnapshot.hhmm(start)) \(next.title)"
  }
}

// MARK: - 小（次の予定）

struct ScheduleSmallView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("今日の予定")
        .font(.caption.bold())
        .foregroundStyle(.white.opacity(0.75))
      if let next = snap.nextEvent(at: now), let start = next.startDate {
        Text(DashSnapshot.hhmm(start))
          .font(.system(size: 30, weight: .bold, design: .rounded))
          .foregroundStyle(.white)
        Text(next.title)
          .font(.headline)
          .foregroundStyle(.white)
          .lineLimit(2)
        if let location = next.location, !location.isEmpty {
          Text(location)
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.75))
            .lineLimit(1)
        }
        Spacer(minLength: 0)
        CountdownText(event: next, now: now)
      } else if let allDay = snap.allDayEvents.first {
        Text("終日")
          .font(.title3.bold())
          .foregroundStyle(.white)
        Text(allDay.title)
          .font(.headline)
          .foregroundStyle(.white)
          .lineLimit(2)
        Spacer(minLength: 0)
      } else {
        Spacer(minLength: 0)
        Text("今日の予定は\nありません")
          .font(.headline)
          .foregroundStyle(.white)
        Spacer(minLength: 0)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://calendar"))
  }
}

/// 次の予定までのカウントダウン（進行中は終了時刻）
struct CountdownText: View {
  var event: DashSnapshot.Event
  var now: Date

  var body: some View {
    if let start = event.startDate, start > now {
      HStack(spacing: 4) {
        Text("あと")
          .font(.caption)
        Text(start, style: .relative)
          .font(.caption.bold())
      }
      .foregroundStyle(Color(red: 0.55, green: 0.75, blue: 1.0))
    } else if let end = event.endDate {
      Text("進行中 · \(DashSnapshot.hhmm(end))まで")
        .font(.caption.bold())
        .foregroundStyle(Color(red: 0.55, green: 0.75, blue: 1.0))
    }
  }
}

// MARK: - 中（次の4件）

struct ScheduleMediumView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    let rows = displayRows(limit: 4)
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 6) {
        Text("今日の予定")
          .font(.caption.bold())
          .foregroundStyle(.white.opacity(0.8))
        Spacer(minLength: 4)
        Text(headerMeta)
          .font(.caption2)
          .foregroundStyle(.white.opacity(0.85))
          .lineLimit(1)
      }
      .frame(height: 15)
      if rows.isEmpty {
        Spacer(minLength: 0)
        Text("今日の予定はありません")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.85))
        Spacer(minLength: 0)
      } else {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(Array(rows.enumerated()), id: \.offset) { _, event in
            ScheduleRow(event: event, now: now)
          }
        }
        Spacer(minLength: 0)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://calendar"))
  }

  private var headerMeta: String {
    let remaining = snap.remainingEvents(at: now).count
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.month, .day, .weekday], from: now)
    let weekdays = ["日", "月", "火", "水", "木", "金", "土"]
    let dow = weekdays[max(0, min(6, (c.weekday ?? 1) - 1))]
    var text = "\(c.month ?? 0)/\(c.day ?? 0)（\(dow)）"
    if remaining > 0 { text += " · あと\(remaining)件" }
    return text
  }

  private func displayRows(limit: Int) -> [DashSnapshot.Event] {
    let allDay = snap.allDayEvents
    let timed = snap.upcomingTimedEvents(at: now)
    return Array((allDay + timed).prefix(limit))
  }
}

// MARK: - 大（残り全部）

struct ScheduleLargeView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    let rows = displayRows(limit: 10)
    let total = snap.allDayEvents.count + snap.upcomingTimedEvents(at: now).count
    VStack(alignment: .leading, spacing: 3) {
      HStack(spacing: 6) {
        Text("今日の予定")
          .font(.caption.bold())
          .foregroundStyle(.white.opacity(0.8))
        Spacer(minLength: 4)
        if total > 0 {
          Text("あと\(total)件")
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.85))
        }
      }
      .frame(height: 15)
      if rows.isEmpty {
        Spacer(minLength: 0)
        Text("今日の予定はありません")
          .font(.caption)
          .foregroundStyle(.white.opacity(0.85))
        Spacer(minLength: 0)
      } else {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(Array(rows.enumerated()), id: \.offset) { _, event in
            ScheduleRow(event: event, now: now)
          }
        }
        if total > rows.count {
          Text("ほか \(total - rows.count)件")
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.6))
        }
        Spacer(minLength: 0)
      }
      if let next = snap.nextEvent(at: now), let start = next.startDate, start > now {
        HStack(spacing: 4) {
          Text("次は \(DashSnapshot.hhmm(start)) \(next.title)")
            .font(.caption2)
            .lineLimit(1)
          Text(start, style: .relative)
            .font(.caption2.bold())
        }
        .foregroundStyle(Color(red: 0.55, green: 0.75, blue: 1.0))
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://calendar"))
  }

  private func displayRows(limit: Int) -> [DashSnapshot.Event] {
    Array((snap.allDayEvents + snap.upcomingTimedEvents(at: now)).prefix(limit))
  }
}

/// 予定1行（時刻・タイトル・場所）
struct ScheduleRow: View {
  var event: DashSnapshot.Event
  var now: Date

  var body: some View {
    HStack(spacing: 8) {
      timeColumn
        .frame(width: 86, alignment: .leading)
      VStack(alignment: .leading, spacing: 0) {
        Text(event.title)
          .font(.caption)
          .foregroundStyle(.white)
          .lineLimit(1)
        if let location = event.location, !location.isEmpty {
          Text(location)
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.65))
            .lineLimit(1)
        }
      }
      Spacer(minLength: 0)
    }
    .frame(height: 26)
  }

  @ViewBuilder
  private var timeColumn: some View {
    if event.allDay {
      Text("終日")
        .font(.caption.bold())
        .foregroundStyle(.white.opacity(0.85))
    } else if isOngoing {
      VStack(alignment: .leading, spacing: 0) {
        Text("進行中")
          .font(.caption2.bold())
          .foregroundStyle(Color(red: 0.55, green: 0.75, blue: 1.0))
        if let end = event.endDate {
          Text("〜\(DashSnapshot.hhmm(end))")
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.75))
        }
      }
    } else if let start = event.startDate, let end = event.endDate {
      Text("\(DashSnapshot.hhmm(start))–\(DashSnapshot.hhmm(end))")
        .font(.caption.monospacedDigit())
        .foregroundStyle(.white.opacity(0.9))
        .lineLimit(1)
    }
  }

  private var isOngoing: Bool {
    guard let start = event.startDate, let end = event.endDate else { return false }
    return start <= now && now < end
  }
}

// MARK: - ロック画面

struct ScheduleRectangularView: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("次の予定")
        .font(.caption2.bold())
        .widgetAccentable()
      if let next = snap.nextEvent(at: now), let start = next.startDate {
        Text("\(DashSnapshot.hhmm(start)) \(next.title)")
          .font(.caption.bold())
          .lineLimit(1)
        CountdownText(event: next, now: now)
      } else if let allDay = snap.allDayEvents.first {
        Text("終日 \(allDay.title)")
          .font(.caption.bold())
          .lineLimit(1)
      } else {
        Text("今日の予定はありません")
          .font(.caption)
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
      Text("\(snap.remainingEvents(at: now).count)")
        .font(.title3.bold())
      Text("予定")
        .font(.caption2)
    }
    .widgetURL(URL(string: "musedash://calendar"))
  }
}

struct ScheduleStaleView: View {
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
          Image(systemName: "calendar")
            .font(.title3)
          Text("アプリを開いて更新")
            .font(.caption.bold())
          Text("今日の予定を表示します")
            .font(.caption2)
            .opacity(0.75)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
    .foregroundStyle(.white)
    .widgetURL(URL(string: "musedash://calendar"))
  }
}
