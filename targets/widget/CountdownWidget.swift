import SwiftUI
import WidgetKit

// 試験カウントダウンウィジェット（Phase 48 で最終仕様 v2 へ全面改訂）。
// 中は左116＋区切り28＋右170。右はタスク小の文法（見出し＋残り件数、
// 白ボックス52、統計2行＋▶）。計測中で変わるのは右半分だけ。
// あと1日の数字だけ朱、当日の「今日」は墨、終了後は「終了」を副色で。
// 日数は表示日（JST）基準で計算し、深夜0時のエントリで切り替わる。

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
      .accessoryInline,
    ])
    .contentMarginsDisabled()
  }
}

struct CountdownWidgetView: View {
  @Environment(\.widgetFamily) private var envFamily
  var entry: DashEntry
  var familyOverride: WidgetFamily? = nil

  private var family: WidgetFamily { familyOverride ?? envFamily }

  var body: some View {
    content
      .containerBackground(for: .widget) {
        DashWidgetBackground()
      }
  }

  private var snap: DashSnapshot? { entry.snapshot }
  private var isStale: Bool {
    guard let snap else { return true }
    return snap.isStale(on: entry.date)
  }
  private var days: Int {
    snap?.examDaysRemaining(at: entry.date) ?? 0
  }

  @ViewBuilder
  private var content: some View {
    switch family {
    case .systemMedium:
      CountdownMediumView(snap: snap, now: entry.date, stale: isStale)
    case .accessoryRectangular:
      CountdownRectangularView(snap: snap, now: entry.date, stale: isStale)
    case .accessoryCircular:
      CountdownCircularView(days: days, stale: snap == nil)
    case .accessoryInline:
      Text(inlineText)
    default:
      CountdownSmallView(snap: snap, now: entry.date, stale: isStale)
    }
  }

  private var inlineText: String {
    guard let snap else { return "しずくを開いて更新" }
    let head: String
    if days > 0 {
      head = "\(snap.examNameValue)まであと\(days)日"
    } else if days == 0 {
      head = "\(snap.examNameValue)は今日"
    } else {
      head = "\(snap.examNameValue)は終了"
    }
    if isStale { return head }
    return "\(head)・残り\(snap.remainingCount)件"
  }
}

/// 残り日数の大きな表示（あとN日／今日／終了）。
/// あと1日の数字だけ朱、当日の「今日」は墨、終了は副色。
struct CountdownDaysHero: View {
  var days: Int
  var numeralSize: CGFloat = 50
  var atoAbove: Bool = true

  var body: some View {
    if days > 0 {
      VStack(spacing: 0) {
        if atoAbove {
          Text("あと")
            .font(.system(size: 12))
            .foregroundStyle(DashColor.slate)
        }
        HStack(alignment: .firstTextBaseline, spacing: 2) {
          if !atoAbove {
            Text("あと")
              .font(.system(size: 13))
              .foregroundStyle(DashColor.slate)
          }
          Text("\(days)")
            .font(.system(size: numeralSize, weight: .semibold).monospacedDigit())
            .foregroundStyle(days == 1 ? DashColor.vermilion : DashColor.ink)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
          Text("日")
            .font(.system(size: 20, weight: .semibold))
            .foregroundStyle(DashColor.ink)
        }
      }
    } else if days == 0 {
      Text("今日")
        .font(.system(size: 44, weight: .semibold))
        .foregroundStyle(DashColor.ink)
    } else {
      Text("終了")
        .font(.system(size: 44, weight: .semibold))
        .foregroundStyle(DashColor.slate)
    }
  }
}

// MARK: - 小（全て中央）

struct CountdownSmallView: View {
  var snap: DashSnapshot?
  var now: Date
  var stale: Bool

  var body: some View {
    VStack(spacing: 0) {
      if let snap {
        examNameBlock(snap)
          .frame(height: 26)
        Text(snap.examDateTextShort)
          .font(.system(size: 12).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(height: 14)
        CountdownDaysHero(days: snap.examDaysRemaining(at: now), numeralSize: 44, atoAbove: false)
          .frame(height: 50)
        Spacer(minLength: 0)
        if stale {
          HStack(spacing: 4) {
            Image(systemName: "arrow.clockwise")
              .font(.system(size: 10))
            Text("アプリを開いて更新")
              .font(.system(size: 11))
          }
          .foregroundStyle(DashColor.slate)
          .frame(height: 28)
        } else {
          VStack(spacing: 1) {
            statsRow(label: "残り", value: "\(snap.remainingCount)件")
            if let actual = snap.actualText(at: now) {
              statsRow(label: "実績", value: actual)
            }
          }
          .frame(height: 28)
        }
      } else {
        Spacer(minLength: 0)
        Text("アプリを開いて更新")
          .font(.system(size: 12))
          .foregroundStyle(DashColor.slate)
        Spacer(minLength: 0)
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .widgetURL(URL(string: "musedash://"))
  }

  private func examNameBlock(_ snap: DashSnapshot) -> some View {
    let name = snap.examNameValue
    return Group {
      if name.count <= 9 {
        Text(name)
          .font(.system(size: 14, weight: .semibold))
          .lineLimit(1)
      } else if name.count <= 12 {
        Text(name)
          .font(.system(size: 14, weight: .semibold))
          .lineLimit(1)
          .minimumScaleFactor(0.75)
      } else {
        Text(name)
          .font(.system(size: 12, weight: .semibold))
          .lineLimit(2)
          .minimumScaleFactor(0.85)
      }
    }
    .foregroundStyle(DashColor.ink)
    .multilineTextAlignment(.center)
  }

  private func statsRow(label: String, value: String) -> some View {
    HStack(spacing: 4) {
      Text(label)
        .font(.system(size: 10))
        .foregroundStyle(DashColor.slate)
      Text(value)
        .font(.system(size: 11.5, weight: .semibold).monospacedDigit())
        .foregroundStyle(DashColor.ink)
    }
  }
}

// MARK: - 中（左116＋区切り28＋右170）

struct CountdownMediumView: View {
  var snap: DashSnapshot?
  var now: Date
  var stale: Bool

  var body: some View {
    HStack(spacing: 0) {
      leftColumn
        .frame(width: 116)
      // 区切り帯28（線は中央、高さ68で中帯に合わせる）
      ZStack {
        Rectangle()
          .fill(DashColor.slate.opacity(0.3))
          .frame(width: 1, height: 68)
      }
      .frame(width: 28)
      rightColumn
        .frame(width: 170)
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .widgetURL(URL(string: "musedash://"))
  }

  private var leftColumn: some View {
    VStack(spacing: 0) {
      if let snap {
        Text(snap.examNameValue)
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(snap.examDaysRemaining(at: now) < 0 ? DashColor.slate : DashColor.ink)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
          .frame(height: 18)
        Text(snap.examDateText)
          .font(.system(size: 12).monospacedDigit())
          .foregroundStyle(DashColor.slate)
          .frame(height: 16)
        Spacer(minLength: 0)
        CountdownDaysHero(days: snap.examDaysRemaining(at: now), numeralSize: 50, atoAbove: true)
        Spacer(minLength: 0)
      } else {
        Spacer(minLength: 0)
        Text("アプリを開いて更新")
          .font(.system(size: 11))
          .foregroundStyle(DashColor.slate)
          .multilineTextAlignment(.center)
        Spacer(minLength: 0)
      }
    }
    .frame(maxHeight: .infinity)
  }

  /// 右170pt: タスク小の文法（見出し＋残り件数、白ボックス52、統計2行＋▶）
  @ViewBuilder
  private var rightColumn: some View {
    if let snap, !stale {
      if snap.timer.isActive {
        rightRunning(snap)
      } else {
        rightNormal(snap)
      }
    } else {
      VStack(alignment: .leading, spacing: 0) {
        Text("今日のタスク")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DashColor.ink)
          .frame(height: 16, alignment: .leading)
        Spacer(minLength: 0)
        HStack(spacing: 4) {
          Image(systemName: "arrow.clockwise")
            .font(.system(size: 10))
          Text("アプリを開いて更新")
            .font(.system(size: 11))
          Spacer(minLength: 0)
        }
        .foregroundStyle(DashColor.slate)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
          RoundedRectangle(cornerRadius: 8)
            .fill(Color.white.opacity(0.5))
        )
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func rightHeader(_ snap: DashSnapshot) -> some View {
    HStack(alignment: .center, spacing: 4) {
      if snap.timer.isActive {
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

  /// 右の下段（統計2行＋ボタン）。タスク小と同じく上下中央軸を揃える
  private func rightBottomRow<Control: View>(
    _ snap: DashSnapshot,
    @ViewBuilder control: () -> Control
  ) -> some View {
    HStack(alignment: .center, spacing: 4) {
      StatsTwoLines(snap: snap, now: now)
      Spacer(minLength: 0)
      control()
    }
    .frame(height: 38, alignment: .center)
  }

  private func rightNormal(_ snap: DashSnapshot) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      rightHeader(snap)
      if snap.tasks.isEmpty {
        // 空状態でもカードの位置・高さは通常と同一に固定する
        Spacer(minLength: 0)
        GlassCard {
          Text("タスクはありません")
            .font(.system(size: 12))
            .foregroundStyle(DashColor.slate)
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .frame(height: 52)
        }
        Spacer(minLength: 0)
        rightBottomRow(snap) {
          Color.clear.frame(width: 32, height: 38)
        }
      } else if snap.remainingCount == 0 {
        Spacer().frame(height: 6)
        // タスク小・全完了と同じ配置（実績と件数は横並び1段、
        // リストはその下で2行＋フェード、行間4pt）
        VStack(alignment: .leading, spacing: 0) {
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
          DissolvingList(
            rows: snap.recentCompletedList,
            rowHeight: 20,
            rowSpacing: 4,
            maxRows: 3,
            visibleHeight: snap.recentCompletedList.count > 2
              ? 56
              : max(0, CGFloat(snap.recentCompletedList.count) * 24 - 4)
          ) { item in
            CompletedRow(item: item, showElapsed: false)
          }
          .frame(height: 56, alignment: snap.recentCompletedList.count > 2 ? .topLeading : .center)
          Spacer().frame(height: 4)
        }
      } else if let next = snap.remainingTasks.first {
        Spacer(minLength: 0)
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
        rightBottomRow(snap) {
          TaskTimerControl(snap: snap, task: next, size: 32, hitHeight: 38, hitWidth: 32)
        }
      }
    }
  }

  private func rightRunning(_ snap: DashSnapshot) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      rightHeader(snap)
      Spacer().frame(height: 6)
      TwoLineTitle(material: snap.timer.materialText, content: snap.timer.contentText)
        .frame(height: 32, alignment: .topLeading)
      Spacer().frame(height: 4)
      ElapsedLiveText(timer: snap.timer, size: 30)
        .frame(height: 36, alignment: .leading)
      Spacer(minLength: 0)
      rightBottomRow(snap) {
        TimerControlPair(timer: snap.timer, size: 32, hitHeight: 38, hitWidth: 32)
      }
    }
  }
}

// MARK: - ロック画面

struct CountdownRectangularView: View {
  var snap: DashSnapshot?
  var now: Date
  var stale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      if let snap {
        Text(snap.examNameValue)
          .font(.system(size: 12, weight: .semibold))
          .widgetAccentable()
          .lineLimit(1)
        Text(snap.examCountdownText(at: now))
          .font(.system(size: 13, weight: .bold).monospacedDigit())
        if stale {
          Text("アプリを開いて更新")
            .font(.system(size: 11))
        } else {
          Text(snap.statsLine(at: now))
            .font(.system(size: 11).monospacedDigit())
            .lineLimit(1)
        }
      } else {
        Text("アプリを開いて更新")
          .font(.system(size: 12))
      }
    }
    .padding(6)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .widgetURL(URL(string: "musedash://"))
  }
}

struct CountdownCircularView: View {
  var days: Int
  var stale: Bool = false

  var body: some View {
    VStack(spacing: 0) {
      if stale {
        Image(systemName: "arrow.clockwise")
          .font(.system(size: 18))
      } else if days > 0 {
        Text("\(days)")
          .font(.system(size: 24, weight: .bold).monospacedDigit())
          .lineLimit(1)
          .minimumScaleFactor(0.75)
        Text("日")
          .font(.system(size: 10))
      } else {
        Text(days == 0 ? "今日" : "終了")
          .font(.system(size: 14, weight: .bold))
      }
    }
    .widgetURL(URL(string: "musedash://"))
  }
}
