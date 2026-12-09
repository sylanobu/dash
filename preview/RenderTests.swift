import SwiftUI
import WidgetKit
import XCTest

// Phase 48: ウィジェットの実物 SwiftUI を実寸（pt）で PNG 化するテスト。
// iPhone 16e（390×844pt）の実寸: small 158×158 / medium 338×158 /
// large 338×354 / accessoryRectangular 160×72 / circular 72×72 /
// inline 234×26。Live Activity はロック画面 338×120、
// Dynamic Island 展開 338×160 で描く。scale 3。
// 出力先: 環境変数 PREVIEW_EXPORT_DIR（xcodebuild からは
// TEST_RUNNER_PREVIEW_EXPORT_DIR で渡す）。無ければ Documents/previews。
//
// Phase 48 で widgetFamily を familyOverride で注入できるようにし、
// 中サイズが小の引き伸ばしになる欠陥を直した。サンプルは
// 通常／計測中／一時停止／全完了／期限超過／空／明日画面／当日／終了後／
// stale を網羅する。

@MainActor
final class RenderTests: XCTestCase {
  private var exportDir: URL {
    let env = ProcessInfo.processInfo.environment
    if let dir = env["PREVIEW_EXPORT_DIR"] ?? env["TEST_RUNNER_PREVIEW_EXPORT_DIR"], !dir.isEmpty {
      return URL(fileURLWithPath: dir)
    }
    if let host = env["SIMULATOR_HOST_HOME"], !host.isEmpty {
      return URL(fileURLWithPath: host).appendingPathComponent("work/dash/dash/preview/preview-pngs")
    }
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    return docs.appendingPathComponent("previews")
  }

  override func setUpWithError() throws {
    print("PREVIEW_EXPORT_DIR=\(exportDir.path)")
    try FileManager.default.createDirectory(at: exportDir, withIntermediateDirectories: true)
  }

  /// dark=true はロック画面（アクセサリ・LA）想定の暗い地
  private func render<V: View>(_ view: V, size: CGSize, name: String, dark: Bool = false) throws {
    let content = ZStack {
      if dark {
        Color(white: 0.12)
      } else {
        LinearGradient(
          colors: [
            Color(red: 0.78, green: 0.83, blue: 0.90),
            Color(red: 0.85, green: 0.89, blue: 0.94),
            Color(red: 0.75, green: 0.84, blue: 0.88),
          ],
          startPoint: .topLeading,
          endPoint: .bottomTrailing
        )
      }
      view
    }
    .frame(width: size.width, height: size.height)
    .clipShape(RoundedRectangle(cornerRadius: dark ? 0 : 24))
    // ロック画面アクセサリは暗い地＋ダーク配色で描き、透過で見えない状態を避ける
    .environment(\.colorScheme, dark ? .dark : .light)

    let renderer = ImageRenderer(content: content)
    renderer.scale = 3
    let image = try XCTUnwrap(renderer.uiImage, "render failed: \(name)")
    let data = try XCTUnwrap(image.pngData(), "png failed: \(name)")
    try data.write(to: exportDir.appendingPathComponent("\(name).png"))
  }

  private func renderWidget<V: View>(_ view: V, family: WidgetFamily, name: String) throws {
    let size: CGSize
    var dark = false
    switch family {
    case .systemSmall: size = CGSize(width: 158, height: 158)
    case .systemMedium: size = CGSize(width: 338, height: 158)
    case .systemLarge: size = CGSize(width: 338, height: 354)
    case .accessoryRectangular: size = CGSize(width: 160, height: 72); dark = true
    case .accessoryCircular: size = CGSize(width: 72, height: 72); dark = true
    case .accessoryInline: size = CGSize(width: 234, height: 26); dark = true
    default: size = CGSize(width: 158, height: 158)
    }
    try render(view, size: size, name: name, dark: dark)
  }

  // MARK: - サンプルデータ

  private func task(
    _ id: String, _ title: String, _ done: Bool,
    material: String? = nil, overdue: Bool = false, elapsed: Double = 0
  ) -> DashSnapshot.Task {
    DashSnapshot.Task(
      id: id,
      title: title,
      estValue: 30,
      done: done,
      materialId: material == nil ? nil : "m-\(id)",
      material: material,
      subject: nil,
      overdue: overdue,
      elapsedMinutesValue: elapsed
    )
  }

  private func snapshot(
    timer: DashSnapshot.Timer,
    tasks: [DashSnapshot.Task],
    events: [DashSnapshot.Event] = [],
    tomorrowEvents: [DashSnapshot.Event] = [],
    dayAfterEvents: [DashSnapshot.Event] = [],
    stale: Bool = false,
    examDate: String = "2027-01-17",
    recentCompleted: [DashSnapshot.RecentCompleted]? = nil
  ) -> DashSnapshot {
    var snap = DashSnapshot(
      version: 3,
      date: stale ? "2026-12-07" : DashSnapshot.jstDateString(Date()),
      updatedAtEpochMs: Date().timeIntervalSince1970 * 1000,
      tasks: tasks,
      remainingCount: 0,
      remainingMinutesValue: 0,
      totalMinutesValue: 0,
      doneMinutesValue: 0,
      doneCount: 0,
      actualMinutesTodayValue: 95,
      hasActualMinutes: true,
      recentCompleted: recentCompleted ?? [
        DashSnapshot.RecentCompleted(id: "t1", title: "場合の数 1-5", material: "青チャートIA", elapsedMinutesValue: 28),
        DashSnapshot.RecentCompleted(id: "t0", title: "THEME 24", material: "解釈ポラリス1", elapsedMinutesValue: 22),
        DashSnapshot.RecentCompleted(id: "t-1", title: "1-10", material: "基礎英作文", elapsedMinutesValue: 18),
        DashSnapshot.RecentCompleted(id: "t-2", title: "801-900", material: "LEAP", elapsedMinutesValue: 12),
      ],
      materialActuals: [
        DashSnapshot.MaterialActual(material: "青チャートIA", minutesValue: 45),
        DashSnapshot.MaterialActual(material: "解釈ポラリス1", minutesValue: 30),
        DashSnapshot.MaterialActual(material: "LEAP", minutesValue: 20),
      ],
      timer: timer,
      events: events,
      tomorrowEvents: tomorrowEvents,
      dayAfterEvents: dayAfterEvents,
      examName: "共テ体験受験",
      examDateISO: examDate
    )
    snap.recomputeCounts()
    snap.doneCount = 4
    return snap
  }

  private var sampleTasks: [DashSnapshot.Task] {
    [
      task("t1", "場合の数 1-5", true, material: "青チャートIA", elapsed: 28),
      task("t2", "THEME 25", false, material: "解釈ポラリス1"),
      task("t3", "文化の始まり", false, material: "河野塾 日本史通史"),
      task("t4", "901-1050", false, material: "LEAP"),
      task("t5", "1-10", false, material: "基礎英作文"),
      task("t6", "II", false, material: "古文常識", overdue: true),
      task("t7", "⑮", false, material: "Aim High"),
    ]
  }

  private func runningTimer() -> DashSnapshot.Timer {
    let nowMs = Date().timeIntervalSince1970 * 1000
    return DashSnapshot.Timer(
      state: "running",
      materialName: "解釈ポラリス1",
      startEpochMs: nowMs - 754_000,
      accumulatedSeconds: 0,
      recordId: "r1",
      taskId: "t2",
      name: "THEME 25",
      materialId: "m-t2",
      material: "解釈ポラリス1",
      subject: "英語",
      segmentStartedAtEpochMs: nowMs - 754_000,
      accumulatedMs: 0
    )
  }

  private func pausedTimer() -> DashSnapshot.Timer {
    let nowMs = Date().timeIntervalSince1970 * 1000
    return DashSnapshot.Timer(
      state: "paused",
      materialName: "解釈ポラリス1",
      startEpochMs: nowMs - 754_000,
      accumulatedSeconds: 754,
      recordId: "r1",
      taskId: "t2",
      name: "THEME 25",
      materialId: "m-t2",
      material: "解釈ポラリス1",
      subject: "英語",
      segmentStartedAtEpochMs: nowMs - 754_000,
      accumulatedMs: 754_000,
      pausedAtEpochMs: nowMs
    )
  }

  private func event(
    _ title: String, startOffsetMin: Double, endOffsetMin: Double,
    allDay: Bool = false, location: String? = nil
  ) -> DashSnapshot.Event {
    let now = Date()
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    formatter.timeZone = TimeZone(identifier: "Asia/Tokyo")
    return DashSnapshot.Event(
      id: "e-\(title)-\(Int(startOffsetMin))",
      title: title,
      startISO: formatter.string(from: now.addingTimeInterval(startOffsetMin * 60)),
      endISO: formatter.string(from: now.addingTimeInterval(endOffsetMin * 60)),
      allDay: allDay,
      location: location,
      calendarName: "学校"
    )
  }

  private var sampleEvents: [DashSnapshot.Event] {
    [
      event("書道展", startOffsetMin: -60, endOffsetMin: 600, allDay: true),
      event("東進 飛翔 第1回", startOffsetMin: -30, endOffsetMin: 60, location: "東進ハイスクール"),
      event("書道部", startOffsetMin: 120, endOffsetMin: 240, location: "書道室"),
      event("歯医者", startOffsetMin: 300, endOffsetMin: 345),
      event("友達と通話", startOffsetMin: 480, endOffsetMin: 540),
      event("昼食", startOffsetMin: 600, endOffsetMin: 645),
      event("図書館", startOffsetMin: 720, endOffsetMin: 810),
    ]
  }

  private var sampleTomorrowEvents: [DashSnapshot.Event] {
    [
      event("学校", startOffsetMin: 1440 + 60, endOffsetMin: 1440 + 420),
      event("東進 飛翔 第2回", startOffsetMin: 1440 + 600, endOffsetMin: 1440 + 690),
      event("部活", startOffsetMin: 1440 + 900, endOffsetMin: 1440 + 960),
      event("東進 TM", startOffsetMin: 1440 + 1080, endOffsetMin: 1440 + 1200),
    ]
  }

  // MARK: - タスクウィジェット

  func testTaskWidgets() throws {
    let now = Date()
    let idle = DashSnapshot.Timer(state: "idle")
    let running = snapshot(timer: runningTimer(), tasks: sampleTasks, events: sampleEvents, tomorrowEvents: sampleTomorrowEvents)
    let paused = snapshot(timer: pausedTimer(), tasks: sampleTasks, events: sampleEvents, tomorrowEvents: sampleTomorrowEvents)
    let normal = snapshot(timer: idle, tasks: sampleTasks, events: sampleEvents, tomorrowEvents: sampleTomorrowEvents)
    let manyCompleted = (0..<8).map { i in
      DashSnapshot.RecentCompleted(id: "c\(i)", title: "完了タスク\(i + 1)", material: "教材\(i + 1)", elapsedMinutesValue: Double(10 + i * 3))
    }
    let allDone = snapshot(timer: idle, tasks: sampleTasks.map { var t = $0; t.done = true; t.overdue = false; return t }, recentCompleted: manyCompleted)
    let empty = snapshot(timer: idle, tasks: [])
    let stale = snapshot(timer: idle, tasks: sampleTasks, stale: true)

    for (snap, tag) in [(normal, "normal"), (running, "running"), (paused, "paused"), (allDone, "alldone"), (empty, "empty")] {
      try renderWidget(
        DashWidgetView(entry: DashEntry(date: now, snapshot: snap), familyOverride: .systemSmall),
        family: .systemSmall, name: "tasks-small-\(tag)"
      )
      try renderWidget(
        DashWidgetView(entry: DashEntry(date: now, snapshot: snap), familyOverride: .systemMedium),
        family: .systemMedium, name: "tasks-medium-\(tag)"
      )
      try renderWidget(
        DashWidgetView(entry: DashEntry(date: now, snapshot: snap), familyOverride: .systemLarge),
        family: .systemLarge, name: "tasks-large-\(tag)"
      )
    }
    try renderWidget(
      DashWidgetView(entry: DashEntry(date: now, snapshot: stale), familyOverride: .systemMedium),
      family: .systemMedium, name: "tasks-medium-stale"
    )
    try renderWidget(
      DashWidgetView(entry: DashEntry(date: now, snapshot: running), familyOverride: .accessoryRectangular),
      family: .accessoryRectangular, name: "tasks-rectangular"
    )
    try renderWidget(
      DashWidgetView(entry: DashEntry(date: now, snapshot: running), familyOverride: .accessoryCircular),
      family: .accessoryCircular, name: "tasks-circular"
    )
    try renderWidget(
      DashWidgetView(entry: DashEntry(date: now, snapshot: running), familyOverride: .accessoryInline),
      family: .accessoryInline, name: "tasks-inline"
    )
  }

  // MARK: - 予定ウィジェット

  func testScheduleWidgets() throws {
    let now = Date()
    let idle = DashSnapshot.Timer(state: "idle")
    let normal = snapshot(timer: idle, tasks: [], events: sampleEvents, tomorrowEvents: sampleTomorrowEvents)
    let finished = snapshot(
      timer: idle, tasks: [],
      events: [event("終わった予定", startOffsetMin: -180, endOffsetMin: -60)],
      tomorrowEvents: sampleTomorrowEvents,
      dayAfterEvents: [event("模試", startOffsetMin: 2880 + 60, endOffsetMin: 2880 + 300)]
    )
    let allDayOnly = snapshot(
      timer: idle, tasks: [],
      events: [event("書道展", startOffsetMin: -60, endOffsetMin: 600, allDay: true)]
    )
    let empty = snapshot(timer: idle, tasks: [], events: [])
    let stale = snapshot(timer: idle, tasks: [], events: sampleEvents, stale: true)

    for (snap, tag) in [(normal, "normal"), (finished, "tomorrow"), (allDayOnly, "allday"), (empty, "empty")] {
      try renderWidget(
        ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: snap), familyOverride: .systemSmall),
        family: .systemSmall, name: "schedule-small-\(tag)"
      )
      try renderWidget(
        ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: snap), familyOverride: .systemMedium),
        family: .systemMedium, name: "schedule-medium-\(tag)"
      )
      try renderWidget(
        ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: snap), familyOverride: .systemLarge),
        family: .systemLarge, name: "schedule-large-\(tag)"
      )
    }
    try renderWidget(
      ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: stale), familyOverride: .systemLarge),
      family: .systemLarge, name: "schedule-large-stale"
    )
    try renderWidget(
      ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: normal), familyOverride: .accessoryRectangular),
      family: .accessoryRectangular, name: "schedule-rectangular"
    )
    try renderWidget(
      ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: normal), familyOverride: .accessoryCircular),
      family: .accessoryCircular, name: "schedule-circular"
    )
    try renderWidget(
      ScheduleWidgetView(entry: ScheduleEntry(date: now, snapshot: normal), familyOverride: .accessoryInline),
      family: .accessoryInline, name: "schedule-inline"
    )
  }

  // MARK: - 試験カウントダウン

  func testCountdownWidgets() throws {
    let now = Date()
    let idle = DashSnapshot.Timer(state: "idle")
    let normal = snapshot(timer: idle, tasks: sampleTasks)
    let running = snapshot(timer: runningTimer(), tasks: sampleTasks)
    let tomorrow = DashSnapshot.jstDateString(now.addingTimeInterval(86400))
    let oneDay = snapshot(timer: idle, tasks: sampleTasks, examDate: tomorrow)
    let today = snapshot(timer: idle, tasks: sampleTasks, examDate: DashSnapshot.jstDateString(now))
    let ended = snapshot(timer: idle, tasks: sampleTasks, examDate: "2026-12-01")

    for (snap, tag) in [(normal, "normal"), (running, "running"), (oneDay, "1day"), (today, "today"), (ended, "ended")] {
      try renderWidget(
        CountdownWidgetView(entry: DashEntry(date: now, snapshot: snap), familyOverride: .systemSmall),
        family: .systemSmall, name: "countdown-small-\(tag)"
      )
      try renderWidget(
        CountdownWidgetView(entry: DashEntry(date: now, snapshot: snap), familyOverride: .systemMedium),
        family: .systemMedium, name: "countdown-medium-\(tag)"
      )
    }
    try renderWidget(
      CountdownWidgetView(entry: DashEntry(date: now, snapshot: normal), familyOverride: .accessoryRectangular),
      family: .accessoryRectangular, name: "countdown-rectangular"
    )
    try renderWidget(
      CountdownWidgetView(entry: DashEntry(date: now, snapshot: normal), familyOverride: .accessoryCircular),
      family: .accessoryCircular, name: "countdown-circular"
    )
    try renderWidget(
      CountdownWidgetView(entry: DashEntry(date: now, snapshot: normal), familyOverride: .accessoryInline),
      family: .accessoryInline, name: "countdown-inline"
    )
  }

  // MARK: - Live Activity

  func testLiveActivity() throws {
    let state = TimerActivityAttributes.ContentState(
      isPaused: false,
      startEpochMs: (Date().timeIntervalSince1970 - 754) * 1000,
      accumulatedSeconds: 0,
      remainingCount: 5,
      doneMinutes: 30,
      totalMinutes: 260,
      taskId: "t2"
    )
    let pausedState = TimerActivityAttributes.ContentState(
      isPaused: true,
      startEpochMs: (Date().timeIntervalSince1970 - 754) * 1000,
      accumulatedSeconds: 754,
      remainingCount: 5,
      doneMinutes: 30,
      totalMinutes: 260,
      taskId: "t2"
    )

    for (s, tag) in [(state, "running"), (pausedState, "paused")] {
      try render(
        TimerLockScreenView(materialName: "解釈ポラリス1", taskName: "THEME 25", state: s)
          .padding(14)
          .frame(width: 338, height: 120, alignment: .topLeading)
          .background(DashColor.ground),
        size: CGSize(width: 338, height: 120),
        name: "liveactivity-lockscreen-\(tag)"
      )
      let expanded = VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 6) {
          TimerStateGlyph(paused: s.isPaused)
          OneLineTitle(material: "解釈ポラリス1", content: "THEME 25", size: 15, weight: .semibold, color: .white)
          Spacer()
          ElapsedText(state: s)
            .font(.system(size: 15, weight: .semibold).monospacedDigit())
            .foregroundStyle(s.isPaused ? Color.gray : Color.white)
        }
        TimerExpandedBottomView(state: s)
      }
      .padding(14)
      .background(Color.black)
      try render(expanded, size: CGSize(width: 338, height: 160), name: "liveactivity-expanded-\(tag)", dark: true)

      let compact = HStack(spacing: 6) {
        TimerStateGlyph(paused: s.isPaused)
        ElapsedText(state: s)
          .font(.system(size: 13).monospacedDigit())
          .foregroundStyle(s.isPaused ? Color.gray : Color.white)
      }
      .padding(.horizontal, 10)
      .background(Color.black)
      try render(compact, size: CGSize(width: 120, height: 36), name: "liveactivity-compact-\(tag)", dark: true)

      let minimal = MinimalElapsedText(state: s)
        .font(.system(size: 11).monospacedDigit())
        .foregroundStyle(s.isPaused ? Color.gray : Color.white)
        .padding(.horizontal, 8)
        .background(Color.black)
      try render(minimal, size: CGSize(width: 64, height: 36), name: "liveactivity-minimal-\(tag)", dark: true)
    }
  }
}
