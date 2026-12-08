import SwiftUI
import WidgetKit

// Phase 48: ウィジェット共通のデザイン基盤。
// 世界観はアプリ本体と同一（地 #EDF1F5、墨 #141820、副 #5A6475、
// 弱 #8A94A6、青 #3B5BFF は操作・進捗のみ、朱 #E03E2D は計測ドット・
// 期限超過題名・明日見出しのみ）。濃紺・琥珀は使わない。
// オーロラは背景層のみ（一覧は半透明ガラスカード1枚に載せる）。

enum DashColor {
  static let ground = Color(red: 0.929, green: 0.945, blue: 0.961) // #EDF1F5
  static let ink = Color(red: 0.078, green: 0.094, blue: 0.125) // #141820
  static let slate = Color(red: 0.353, green: 0.392, blue: 0.459) // #5A6475
  static let faint = Color(red: 0.541, green: 0.580, blue: 0.651) // #8A94A6
  static let blue = Color(red: 0.231, green: 0.357, blue: 1.0) // #3B5BFF
  static let vermilion = Color(red: 0.878, green: 0.243, blue: 0.176) // #E03E2D
  static let glassFill = Color.white.opacity(0.62)
  static let glassFillStrong = Color.white.opacity(0.85)
  static let glassBorder = Color.white.opacity(0.75)
}

/// ウィジェット背景（地＋オーロラの放射光。背景層のみ）
struct DashWidgetBackground: View {
  var body: some View {
    ZStack {
      DashColor.ground
      RadialGradient(
        colors: [Color(red: 0.114, green: 0.424, blue: 0.831).opacity(0.10), .clear],
        center: UnitPoint(x: 0.15, y: 0.05), startRadius: 0, endRadius: 220
      )
      RadialGradient(
        colors: [Color(red: 0.133, green: 0.757, blue: 0.839).opacity(0.09), .clear],
        center: UnitPoint(x: 0.9, y: 0.1), startRadius: 0, endRadius: 200
      )
      RadialGradient(
        colors: [Color(red: 0.204, green: 0.827, blue: 0.600).opacity(0.06), .clear],
        center: UnitPoint(x: 0.85, y: 0.95), startRadius: 0, endRadius: 200
      )
    }
  }
}

/// 一覧を載せる半透明ガラスカード（行ごとに白を敷かない）
struct GlassCard<Content: View>: View {
  @ViewBuilder var content: () -> Content

  var body: some View {
    content()
      .background(
        RoundedRectangle(cornerRadius: 14)
          .fill(DashColor.glassFill)
          .overlay(
            RoundedRectangle(cornerRadius: 14)
              .strokeBorder(DashColor.glassBorder, lineWidth: 1)
          )
      )
  }
}

/// 計測ドット（計測中=朱、一時停止=灰）
struct LiveDot: View {
  var paused: Bool
  var size: CGFloat = 8

  var body: some View {
    Circle()
      .fill(paused ? DashColor.faint : DashColor.vermilion)
      .frame(width: size, height: size)
  }
}

/// 四角チェック（見た目20pt、タップ判定は最大44pt。行内では行高に収める）
struct SquareCheckBox: View {
  var checked: Bool = false
  var hitSize: CGFloat = 44

  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 5)
        .fill(checked ? DashColor.blue : Color.clear)
        .overlay(
          RoundedRectangle(cornerRadius: 5)
            .strokeBorder(checked ? DashColor.blue : DashColor.slate.opacity(0.55), lineWidth: 1.5)
        )
        .frame(width: 20, height: 20)
      if checked {
        Image(systemName: "checkmark")
          .font(.system(size: 11, weight: .bold))
          .foregroundStyle(.white)
      }
    }
    .frame(width: hitSize, height: hitSize)
    .contentShape(Rectangle())
  }
}

/// マークのみのボタン（▶ ❚❚ ■）。RN アプリの play-btn と同一意匠:
/// ▶は青の薄い円（bg rgba(59,91,255,0.08)、border 1pt
/// rgba(59,91,255,0.18)）に青い三角（RN パス M8 5.5v13l11-6.5z、
/// 記号はボタン径の 13/36）。❚❚■は墨の薄い円（bg
/// rgba(20,24,32,0.06)、border rgba(20,24,32,0.14)）に墨色の記号。
/// size は円の直径＝仕様のボタン寸法（行▶24／小・カウントダウン▶32／
/// 中計測中❚❚■42／小計測中32／大タイマー帯44／LA40）。
struct MarkButton: View {
  enum Mark {
    case play, pause, stop
  }

  var mark: Mark
  var size: CGFloat = 24
  /// タップ判定の高さ（行内では行高に収める）
  var hitHeight: CGFloat = 44
  /// タップ判定の幅（小ウィジェット等、幅が足りない場所では見た目幅に寄せる）
  var hitWidth: CGFloat = 44
  /// 黒地（Dynamic Island 展開）では白の薄い円にする
  var onDark: Bool = false

  var body: some View {
    ZStack {
      Circle()
        .fill(fillColor)
        .overlay(Circle().strokeBorder(borderColor, lineWidth: 1))
        .frame(width: size, height: size)
      glyph
        .frame(width: glyphBox, height: glyphBox)
    }
    .frame(width: max(hitWidth, size), height: max(size, hitHeight))
    .contentShape(Rectangle())
  }

  /// 記号の描画ボックス（RN: 36pt ボタンに 13px 記号）
  private var glyphBox: CGFloat { size * 13 / 36 }

  private var fillColor: Color {
    if onDark { return Color.white.opacity(0.12) }
    return mark == .play
      ? Color(red: 59 / 255, green: 91 / 255, blue: 1).opacity(0.08)
      : Color(red: 20 / 255, green: 24 / 255, blue: 32 / 255).opacity(0.06)
  }

  private var borderColor: Color {
    if onDark { return Color.white.opacity(0.25) }
    return mark == .play
      ? Color(red: 59 / 255, green: 91 / 255, blue: 1).opacity(0.18)
      : Color(red: 20 / 255, green: 24 / 255, blue: 32 / 255).opacity(0.14)
  }

  private var glyphColor: Color {
    if mark == .play { return DashColor.blue }
    return onDark ? Color.white : DashColor.ink
  }

  /// 24 単位ボックスの記号パス（▶は RN の M8 5.5v13l11-6.5z）
  private var glyph: some View {
    Canvas { context, canvasSize in
      let u = canvasSize.width / 24
      var path = Path()
      switch mark {
      case .play:
        path.move(to: CGPoint(x: 8 * u, y: 5.5 * u))
        path.addLine(to: CGPoint(x: 8 * u, y: 18.5 * u))
        path.addLine(to: CGPoint(x: 19 * u, y: 12 * u))
        path.closeSubpath()
      case .pause:
        path.addRect(CGRect(x: 7 * u, y: 6 * u, width: 3.5 * u, height: 12 * u))
        path.addRect(CGRect(x: 13.5 * u, y: 6 * u, width: 3.5 * u, height: 12 * u))
      case .stop:
        path.addRect(CGRect(x: 7 * u, y: 7 * u, width: 10 * u, height: 10 * u))
      }
      context.fill(path, with: .color(glyphColor))
    }
  }
}

/// 題名の2行表示（教材名は小さく細く／内容は13pt semibold・墨色）。
/// 期限超過の朱はリスト行（中・大）の題名にだけ適用し、小カードの
/// 内容は墨色のままにする。長い題名は0.75倍まで縮小→省略。
struct TwoLineTitle: View {
  var material: String
  var content: String
  var contentSize: CGFloat = 13

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if !material.isEmpty {
        Text(material)
          .font(.system(size: 11, weight: .light))
          .foregroundStyle(DashColor.slate)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
      }
      Text(content)
        .font(.system(size: contentSize, weight: .semibold))
        .foregroundStyle(DashColor.ink)
        .lineLimit(1)
        .minimumScaleFactor(0.75)
    }
  }
}

/// 題名の1行表示「教材│内容」。教材名側を先に切り、内容を優先する。
struct OneLineTitle: View {
  var material: String
  var content: String
  var overdue: Bool = false
  var size: CGFloat = 13
  var weight: Font.Weight = .regular
  var color: Color = DashColor.ink
  /// 教材名を薄くするか（LA は教材│内容を同色・同太さで統一する）
  var materialDimmed: Bool = true

  private var materialColor: Color {
    if overdue { return DashColor.vermilion }
    return materialDimmed ? color.opacity(0.72) : color
  }

  var body: some View {
    HStack(spacing: 0) {
      if !material.isEmpty {
        Text(material)
          .font(.system(size: size, weight: weight))
          .foregroundStyle(materialColor)
          .lineLimit(1)
          .minimumScaleFactor(0.75)
          .layoutPriority(0)
        Text("│")
          .font(.system(size: size, weight: weight))
          .foregroundStyle(materialColor)
          .layoutPriority(1)
      }
      Text(content)
        .font(.system(size: size, weight: weight))
        .foregroundStyle(overdue ? DashColor.vermilion : color)
        .lineLimit(1)
        .minimumScaleFactor(0.75)
        .layoutPriority(2)
    }
  }
}

/// 統計の2行形（完了／実績。ラベル10pt・数値11.5pt）
struct StatsTwoLines: View {
  var snap: DashSnapshot
  var now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      statsRow(label: "完了", value: "\(snap.doneCountValue)件")
      if let actual = snap.actualText(at: now) {
        statsRow(label: "実績", value: actual)
      }
    }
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
    // 小ウィジェットでボタンと並んでも省略されないよう幅を確保する
    .fixedSize(horizontal: true, vertical: false)
  }
}

/// 経過時間のライブ表示（計測中は自動更新、一時停止は凍結・灰色）
struct ElapsedLiveText: View {
  var timer: DashSnapshot.Timer
  var size: CGFloat = 30
  var color: Color = DashColor.ink

  var body: some View {
    Group {
      if timer.isPaused {
        Text(formatElapsed(timer.accumulatedMsValue / 1000))
          .foregroundStyle(DashColor.faint)
      } else {
        Text(
          timerInterval: timer.effectiveStartDate...timer.effectiveStartDate.addingTimeInterval(12 * 3600),
          countsDown: false
        )
        .foregroundStyle(color)
      }
    }
    .font(.system(size: size, weight: .semibold).monospacedDigit())
  }
}

/// タスク行のタイマー操作（開始▶／計測中は❚❚／一時停止中は▶再開）
struct TaskTimerControl: View {
  var snap: DashSnapshot
  var task: DashSnapshot.Task
  var size: CGFloat = 24
  var hitHeight: CGFloat = 44
  var hitWidth: CGFloat = 44

  var body: some View {
    if snap.timer.state == "running" {
      if let taskId = snap.timer.taskId, taskId == task.id {
        Button(intent: PauseTimerIntent()) {
          MarkButton(mark: .pause, size: size, hitHeight: hitHeight, hitWidth: hitWidth)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを一時停止する")
      }
    } else if snap.timer.isPaused {
      if let taskId = snap.timer.taskId, taskId == task.id {
        Button(intent: ResumeTimerIntent()) {
          MarkButton(mark: .play, size: size, hitHeight: hitHeight, hitWidth: hitWidth)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを再開する")
      }
    } else {
      Button(intent: StartTimerIntent(taskID: task.id)) {
        MarkButton(mark: .play, size: size, hitHeight: hitHeight, hitWidth: hitWidth)
      }
      .buttonStyle(.plain)
      .disabled(task.id == nil)
      .accessibilityLabel("タイマーを開始する")
    }
  }
}

/// 計測中の操作（❚❚■、一時停止中は▶■）。■は記録終了のみで完了にしない
struct TimerControlPair: View {
  var timer: DashSnapshot.Timer
  var size: CGFloat = 32
  var hitHeight: CGFloat = 44
  var hitWidth: CGFloat = 44

  var body: some View {
    HStack(spacing: 4) {
      if timer.isPaused {
        Button(intent: ResumeTimerIntent()) {
          MarkButton(mark: .play, size: size, hitHeight: hitHeight, hitWidth: hitWidth)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを再開する")
      } else {
        Button(intent: PauseTimerIntent()) {
          MarkButton(mark: .pause, size: size, hitHeight: hitHeight, hitWidth: hitWidth)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("タイマーを一時停止する")
      }
      Button(intent: StopTimerIntent()) {
        MarkButton(mark: .stop, size: size, hitHeight: hitHeight, hitWidth: hitWidth)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("タイマーを終了する")
    }
  }
}

/// 古いスナップショットの表示（明るい世界観版）
struct DashStaleView: View {
  @Environment(\.widgetFamily) private var family
  var message: String = "今日のタスクを表示します"

  var body: some View {
    Group {
      switch family {
      case .accessoryInline:
        Text("しずくを開いて更新")
      case .accessoryCircular:
        Image(systemName: "arrow.clockwise")
      default:
        VStack(alignment: .leading, spacing: 4) {
          Image(systemName: "timer")
            .font(.title3)
            .foregroundStyle(DashColor.blue)
          Text("アプリを開いて更新")
            .font(.caption.bold())
            .foregroundStyle(DashColor.ink)
          Text(message)
            .font(.caption2)
            .foregroundStyle(DashColor.slate)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
    }
    .widgetURL(URL(string: "musedash://"))
  }
}

/// 完了リストの下部を溶かす表示。既定はフェードのみ（ぼかし層なし。
/// 2026-12-09 本人決定）。遷移は3行目の下3分の1から30ptかけて
/// 透明へ落とす。blur=true のときは教わったぼかし方式（半径3.5pt、
/// 鮮明層とぼかし層の両方が透明へ溶けるクロスフェード、ぼかし層は
/// 左10pt・右6ptはみ出し）を使う（タスク大・計測中のカード用）。
struct DissolvingList<Row: View>: View {
  var rows: [DashSnapshot.RecentCompleted]
  var rowHeight: CGFloat = 26
  var maxRows: Int = 4
  var blur: Bool = false
  /// フェード開始位置（リスト上端からの pt）。nil なら3行目の下3分の1
  var fadeStartOverride: CGFloat? = nil
  /// フェード遷移の長さ（pt）
  var fadeLength: CGFloat = 30
  @ViewBuilder var row: (DashSnapshot.RecentCompleted) -> Row

  private var shownCount: Int { min(maxRows, rows.count) }

  var body: some View {
    let total = rowHeight * CGFloat(max(shownCount, 1))
    // 3行目の下3分の1（2行＋行高の2/3）から溶かす
    let fadeStart = fadeStartOverride ?? (shownCount >= 3
      ? rowHeight * 2 + rowHeight * 2 / 3
      : total * 0.6)
    let startLoc = min(1, fadeStart / total)
    let endLoc = min(1, (fadeStart + fadeLength) / total)
    if blur {
      ZStack(alignment: .topLeading) {
        list.mask(sharpGradient(startLoc: startLoc, endLoc: endLoc))
        blurredLayer(startLoc: startLoc, endLoc: endLoc)
      }
    } else {
      list.mask(sharpGradient(startLoc: startLoc, endLoc: endLoc))
    }
  }

  private func sharpGradient(startLoc: CGFloat, endLoc: CGFloat) -> LinearGradient {
    LinearGradient(
      stops: [
        .init(color: .black, location: 0),
        .init(color: .black, location: startLoc),
        .init(color: .clear, location: endLoc),
      ],
      startPoint: .top, endPoint: .bottom
    )
  }

  /// ぼかし層: 左10pt・右6ptはみ出させ、鮮明層と入れ替わるよう
  /// 遷移区間で不透明になり、下端では透明へ溶ける
  private func blurredLayer(startLoc: CGFloat, endLoc: CGFloat) -> some View {
    let midLoc = startLoc + (endLoc - startLoc) / 2
    return list
      .padding(.leading, 10)
      .padding(.trailing, 6)
      .compositingGroup()
      .blur(radius: 3.5)
      .mask(
        LinearGradient(
          stops: [
            .init(color: .clear, location: 0),
            .init(color: .clear, location: startLoc),
            .init(color: .black, location: midLoc),
            .init(color: .clear, location: endLoc),
          ],
          startPoint: .top, endPoint: .bottom
        )
      )
      .padding(.leading, -10)
      .padding(.trailing, -6)
  }

  private var list: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(rows.prefix(maxRows).enumerated()), id: \.offset) { _, item in
        row(item)
          .frame(height: rowHeight)
      }
    }
  }
}

/// リストの下部が切れる箇所の溶け方（フェードのみ）。最後の行の下3分の1
/// から30ptかけて透明へ落とす。切れていないリストには付けない。
struct BottomDissolve: ViewModifier {
  var active: Bool
  var rowHeight: CGFloat
  var rowCount: Int

  func body(content: Content) -> some View {
    if active, rowCount > 0 {
      let total = rowHeight * CGFloat(rowCount)
      let start = total - rowHeight + rowHeight * 2 / 3
      content.mask(
        LinearGradient(
          stops: [
            .init(color: .black, location: 0),
            .init(color: .black, location: start / total),
            .init(color: .clear, location: min(1, (start + 30) / total)),
          ],
          startPoint: .top, endPoint: .bottom
        )
      )
    } else {
      content
    }
  }
}

extension View {
  func bottomDissolve(active: Bool, rowHeight: CGFloat, rowCount: Int) -> some View {
    modifier(BottomDissolve(active: active, rowHeight: rowHeight, rowCount: rowCount))
  }
}

/// 完了タスク1行（ONチェック＋打ち消し＋右に実績分）
struct CompletedRow: View {
  var item: DashSnapshot.RecentCompleted
  var showElapsed: Bool = true

  var body: some View {
    HStack(spacing: 6) {
      SquareCheckBox(checked: true)
        .frame(width: 20, height: 20)
        .scaleEffect(0.9)
      OneLineTitle(material: item.materialText, content: item.title, size: 12, color: DashColor.slate)
        .strikethrough(true, color: DashColor.faint)
      Spacer(minLength: 4)
      if showElapsed, item.elapsedMinutes > 0 {
        Text(formatHHMM(item.elapsedMinutes))
          .font(.system(size: 11).monospacedDigit())
          .foregroundStyle(DashColor.slate)
      }
    }
  }
}
