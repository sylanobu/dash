import SwiftUI
import WidgetKit

// Phase 46: 試験カウントダウンウィジェット。
// 試験名・試験日は設定「試験カウントダウン」からスナップショット経由で
// 渡る（既定: 共テ体験受験 / 2027-01-17）。日数は表示日（JST）基準で
// 計算し、深夜0時のタイムラインエントリで切り替わる。当日は「当日」、
// 終了後は「終了」。タップでアプリのホームへ。

struct DashCountdownWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(
      kind: "work.shirakatahidenobu.musedash.countdown",
      provider: DashProvider()
    ) { entry in
      CountdownWidgetView(entry: entry)
    }
    .configurationDisplayName("試験カウントダウン")
    .description("試験までの残り日数と今日のタスクを表示します")
    .supportedFamilies([
      .systemSmall,
      .systemMedium,
      .accessoryRectangular,
      .accessoryCircular,
    ])
    .contentMarginsDisabled()
  }
}

struct CountdownWidgetView: View {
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

  private var examName: String {
    entry.snapshot?.examNameValue ?? "共テ体験受験"
  }

  private var examDateISO: String {
    entry.snapshot?.examDateValue ?? "2027-01-17"
  }

  private var days: Int {
    if let snap = entry.snapshot {
      return snap.examDaysRemaining(at: entry.date)
    }
    let today = DashSnapshot.jstDateString(entry.date)
    guard let from = DashSnapshot.parseISODate(today),
          let to = DashSnapshot.parseISODate(examDateISO) else {
      return 0
    }
    return Int((to.timeIntervalSince1970 - from.timeIntervalSince1970) / 86400)
  }

  private var isStale: Bool {
    guard let snap = entry.snapshot else { return true }
    return snap.isStale(on: entry.date)
  }

  @ViewBuilder
  private var content: some View {
    switch family {
    case .systemMedium:
      CountdownMediumView(
        examName: examName,
        examDateISO: examDateISO,
        days: days,
        snap: entry.snapshot,
        stale: isStale
      )
    case .accessoryRectangular:
      CountdownRectangularView(
        examName: examName,
        days: days,
        snap: entry.snapshot,
        stale: isStale
      )
    case .accessoryCircular:
      CountdownCircularView(days: days)
    default:
      CountdownSmallView(
        examName: examName,
        examDateISO: examDateISO,
        days: days,
        snap: entry.snapshot,
        stale: isStale
      )
    }
  }
}

private func examDateText(_ iso: String) -> String {
  guard let date = DashSnapshot.parseISODate(iso) else { return iso }
  var cal = Calendar(identifier: .gregorian)
  cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
  let c = cal.dateComponents([.month, .day], from: date)
  return "\(c.month ?? 0)月\(c.day ?? 0)日"
}

private func countdownHeadline(name: String, days: Int) -> String {
  if days > 0 { return "\(name)まであと\(days)日" }
  if days == 0 { return "\(name)は当日" }
  return "\(name)は終了"
}

/// 大きな残り日数（あとN日 / 当日 / 終了）
struct CountdownDaysText: View {
  var days: Int
  var size: CGFloat

  var body: some View {
    if days > 0 {
      HStack(alignment: .firstTextBaseline, spacing: 2) {
        Text("あと")
          .font(.subheadline)
          .foregroundStyle(.white.opacity(0.85))
        Text("\(days)")
          .font(.system(size: size, weight: .bold, design: .rounded))
          .foregroundStyle(.white)
        Text("日")
          .font(.subheadline)
          .foregroundStyle(.white.opacity(0.85))
      }
    } else {
      Text(days == 0 ? "当日" : "終了")
        .font(.system(size: size, weight: .bold, design: .rounded))
        .foregroundStyle(.white)
    }
  }
}

struct CountdownSmallView: View {
  var examName: String
  var examDateISO: String
  var days: Int
  var snap: DashSnapshot?
  var stale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(examName)
        .font(.caption.bold())
        .foregroundStyle(.white.opacity(0.8))
        .lineLimit(1)
      CountdownDaysText(days: days, size: 38)
      Text(examDateText(examDateISO))
        .font(.caption)
        .foregroundStyle(.white.opacity(0.75))
      Spacer(minLength: 0)
      if stale {
        Text("アプリを開いて更新")
          .font(.caption2)
          .foregroundStyle(.white.opacity(0.75))
      } else if let snap {
        Text(
          snap.remainingCount == 0
            ? "今日のタスク完了"
            : "今日の残り \(snap.remainingCount)件"
        )
        .font(.caption.bold())
        .foregroundStyle(.white)
        ProgressBar(progress: snap.progress)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct CountdownMediumView: View {
  var examName: String
  var examDateISO: String
  var days: Int
  var snap: DashSnapshot?
  var stale: Bool

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      VStack(alignment: .leading, spacing: 4) {
        Text(examName)
          .font(.caption.bold())
          .foregroundStyle(.white.opacity(0.8))
          .lineLimit(2)
        CountdownDaysText(days: days, size: 34)
        Text(examDateText(examDateISO))
          .font(.caption)
          .foregroundStyle(.white.opacity(0.75))
        Spacer(minLength: 0)
        if !stale, let snap {
          ProgressBar(progress: snap.progress, height: 3)
        }
      }
      .frame(width: 112, alignment: .leading)

      Rectangle()
        .fill(.white.opacity(0.18))
        .frame(width: 1)
        .frame(maxHeight: .infinity)

      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text("今日のタスク")
            .font(.caption.bold())
            .foregroundStyle(.white.opacity(0.8))
          Spacer(minLength: 4)
          if !stale, let snap {
            Text(
              snap.remainingCount == 0
                ? "すべて完了"
                : "残り \(snap.remainingCount)件"
            )
            .font(.caption2)
            .foregroundStyle(.white.opacity(0.85))
          }
        }
        .frame(height: 15)
        if stale {
          Text("アプリを開いて更新")
            .font(.caption)
            .foregroundStyle(.white.opacity(0.8))
            .padding(.top, 6)
        } else if let snap {
          if snap.tasks.isEmpty {
            Text("タスクはありません")
              .font(.caption)
              .foregroundStyle(.white.opacity(0.8))
              .padding(.top, 6)
          } else if snap.remainingCount == 0 {
            Label("すべて終わりました", systemImage: "checkmark.circle.fill")
              .font(.subheadline.bold())
              .foregroundStyle(.white)
              .padding(.top, 6)
          } else {
            ForEach(Array(snap.remainingTasks.prefix(4).enumerated()), id: \.offset) { _, task in
              TaskRow(snap: snap, task: task)
            }
            if snap.remainingCount > 4 {
              Text("ほか \(snap.remainingCount - 4)件")
                .font(.caption2)
                .foregroundStyle(.white.opacity(0.6))
            }
          }
        }
        Spacer(minLength: 0)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(10)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct CountdownRectangularView: View {
  var examName: String
  var days: Int
  var snap: DashSnapshot?
  var stale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(countdownHeadline(name: examName, days: days))
        .font(.caption.bold())
        .widgetAccentable()
        .lineLimit(1)
      if stale {
        Text("アプリを開いて更新")
          .font(.caption)
      } else if let snap {
        Text(
          snap.remainingCount == 0
            ? "今日のタスク完了"
            : "今日の残り \(snap.remainingCount)件"
        )
        .font(.caption)
      }
    }
    .padding(6)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct CountdownCircularView: View {
  var days: Int

  var body: some View {
    VStack(spacing: 0) {
      if days > 0 {
        Text("\(days)")
          .font(.system(size: 22, weight: .bold, design: .rounded))
        Text("日")
          .font(.caption2)
      } else {
        Text(days == 0 ? "当日" : "終了")
          .font(.caption.bold())
      }
    }
    .widgetURL(URL(string: "musedash://"))
  }
}
