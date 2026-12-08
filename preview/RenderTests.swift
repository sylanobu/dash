import SwiftUI
import WidgetKit
import XCTest

// Phase 46: ウィジェットの実物 SwiftUI を実寸（pt）で PNG 化するテスト。
// iPhone 16e（390×844pt）の実寸: small 158×158 / medium 338×158 /
// large 338×354 / accessoryRectangular 160×72 / circular 72×72 /
// inline 234×26。Live Activity はロック画面 338×120、
// Dynamic Island 展開 338×160 で描く。scale 3。
// 出力先: 環境変数 PREVIEW_EXPORT_DIR（xcodebuild からは
// TEST_RUNNER_PREVIEW_EXPORT_DIR で渡す）。無ければ Documents/previews。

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

  private func render<V: View>(_ view: V, size: CGSize, name: String, dark: Bool = false) throws {
    let content = ZStack {
      if dark {
        Color(white: 0.12)
      } else {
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
      view
    }
    .frame(width: size.width, height: size.height)
    .clipShape(RoundedRectangle(cornerRadius: dark ? 0 : 24))

    let renderer = ImageRenderer(content: content)
    renderer.scale = 3
    let image = try XCTUnwrap(renderer.uiImage, "render failed: \(name)")
    let data = try XCTUnwrap(image.pngData(), "png failed: \(name)")
    try data.write(to: exportDir.appendingPathComponent("\(name).png"))
  }

  // MARK: - サンプルデータ

  private func task(_ id: String, _ title: String, _ est: Double, _ done: Bool, material: String? = nil) -> DashSnapshot.Task {
    DashSnapshot.Task(
      id: id,
      title: title,
      estValue: est,
      done: done,
      materialId: material == nil ? nil : "m-\(id)",
      material: material,
      subject: nil
    )
  }

  private func snapshot(timer: DashSnapshot.Timer, tasks: [DashSnapshot.Task], events: [DashSnapshot.Event] = [], stale: Bool = false) -> DashSnapshot {
    var snap = DashSnapshot(
      version: 2,
      date: stale ? "2026-12-07" : DashSnapshot.jstDateString(Date()),
      updatedAtEpochMs: Date().timeIntervalSince1970 * 1000,
      tasks: tasks,
      remainingCount: 0,
      remainingMinutesValue: 0,
      totalMinutesValue: 0,
      doneMinutesValue: 0,
      timer: timer,
      events: events
    )
    snap.recomputeCounts()
    return snap
  }

  private var sampleTasks: [DashSnapshot.Task] {
    [
      task("t1", "青チャート 場合の数 1-5", 30, true, material: "青チャートIA"),
      task("t2", "解釈ポラリス THEME 25", 20, false, material: "解釈ポラリス1"),
      task("t3", "河野塾 文化の始まり", 90, false, material: "河野塾 日本史通史"),
      task("t4", "LEAP 901-1050", 25, false, material: "LEAP"),
      task("t5", "基礎英作文 1-10", 80, false, material: "基礎英作文"),
      task("t6", "古文常識 II", 15, false),
      task("t7", "Aim High ⑮", 20, false, material: "Aim High"),
    ]
  }

  private func runningTimer() -> DashSnapshot.Timer {
    DashSnapshot.Timer(
      state: "running",
      materialName: "解釈ポラリス1",
      startEpochMs: (Date().timeIntervalSince1970 - 754) * 1000,
      accumulatedSeconds: 0,
      recordId: "r1",
      taskId: "t2"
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
      name: "解釈ポラリス THEME 25",
      materialId: "m-t2",
      material: "解釈ポラリス1",
      subject: "英語",
      segmentStartedAtEpochMs: nowMs - 754_000,
      accumulatedMs: 754_000,
      pausedAtEpochMs: nowMs
    )
  }

  private func event(_ title: String, startOffsetMin: Double, endOffsetMin: Double, allDay: Bool = false, location: String? = nil) -> DashSnapshot.Event {
    let now = Date()
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    formatter.timeZone = TimeZone(identifier: "Asia/Tokyo")
    return DashSnapshot.Event(
      id: "e-\(title)",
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
    ]
  }

  // MARK: - タスクウィジェット

  func testTaskWidgets() throws {
    let now = Date()
    let running = snapshot(timer: runningTimer(), tasks: sampleTasks)
    let paused = snapshot(timer: pausedTimer(), tasks: sampleTasks)
    let idle = snapshot(timer: DashSnapshot.Timer(state: "idle"), tasks: sampleTasks)
    let allDone = snapshot(timer: DashSnapshot.Timer(state: "idle"), tasks: sampleTasks.map { var t = $0; t.done = true; return t })
    let stale = snapshot(timer: DashSnapshot.Timer(state: "idle"), tasks: sampleTasks, stale: true)

    try render(SmallView(snap: running), size: CGSize(width: 158, height: 158), name: "tasks-small-running")
    try render(SmallView(snap: paused), size: CGSize(width: 158, height: 158), name: "tasks-small-paused")
    try render(SmallView(snap: idle), size: CGSize(width: 158, height: 158), name: "tasks-small-idle")
    try render(MediumView(snap: running), size: CGSize(width: 338, height: 158), name: "tasks-medium-running")
    try render(MediumView(snap: paused), size: CGSize(width: 338, height: 158), name: "tasks-medium-paused")
    try render(MediumView(snap: idle), size: CGSize(width: 338, height: 158), name: "tasks-medium-idle")
    try render(MediumView(snap: allDone), size: CGSize(width: 338, height: 158), name: "tasks-medium-alldone")
    try render(LargeView(snap: running), size: CGSize(width: 338, height: 354), name: "tasks-large-running")
    try render(LargeView(snap: paused), size: CGSize(width: 338, height: 354), name: "tasks-large-paused")
    try render(AccessoryRectangularView(snap: running), size: CGSize(width: 160, height: 72), name: "tasks-rectangular", dark: true)
    try render(AccessoryCircularView(snap: running), size: CGSize(width: 72, height: 72), name: "tasks-circular", dark: true)
    try render(
      DashWidgetView(entry: DashEntry(date: now, snapshot: stale)),
      size: CGSize(width: 338, height: 158),
      name: "tasks-medium-stale"
    )
  }

  // MARK: - 予定ウィジェット

  func testScheduleWidgets() throws {
    let now = Date()
    let normal = snapshot(timer: DashSnapshot.Timer(state: "idle"), tasks: [], events: sampleEvents)
    let empty = snapshot(timer: DashSnapshot.Timer(state: "idle"), tasks: [], events: [])

    try render(ScheduleSmallView(snap: normal, now: now), size: CGSize(width: 158, height: 158), name: "schedule-small")
    try render(ScheduleMediumView(snap: normal, now: now), size: CGSize(width: 338, height: 158), name: "schedule-medium")
    try render(ScheduleLargeView(snap: normal, now: now), size: CGSize(width: 338, height: 354), name: "schedule-large")
    try render(ScheduleMediumView(snap: empty, now: now), size: CGSize(width: 338, height: 158), name: "schedule-medium-empty")
    try render(ScheduleRectangularView(snap: normal, now: now), size: CGSize(width: 160, height: 72), name: "schedule-rectangular", dark: true)
    try render(ScheduleCircularView(snap: normal, now: now), size: CGSize(width: 72, height: 72), name: "schedule-circular", dark: true)
  }

  // MARK: - 試験カウントダウン

  func testCountdownWidgets() throws {
    let now = Date()
    var snap = snapshot(timer: DashSnapshot.Timer(state: "idle"), tasks: sampleTasks)
    snap.examName = "共テ体験受験"
    snap.examDateISO = "2027-01-17"
    let entry = DashEntry(date: now, snapshot: snap)
    try render(CountdownWidgetView(entry: entry), size: CGSize(width: 158, height: 158), name: "countdown-small")
    try render(CountdownWidgetView(entry: entry), size: CGSize(width: 338, height: 158), name: "countdown-medium")
    try render(
      CountdownRectangularView(examName: snap.examNameValue, days: snap.examDaysRemaining(at: now), snap: snap, stale: false),
      size: CGSize(width: 160, height: 72),
      name: "countdown-rectangular",
      dark: true
    )
    try render(
      CountdownCircularView(days: snap.examDaysRemaining(at: now)),
      size: CGSize(width: 72, height: 72),
      name: "countdown-circular",
      dark: true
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
    try render(
      TimerLockScreenView(materialName: "解釈ポラリス1", state: state)
        .padding()
        .background(Color(red: 0.06, green: 0.09, blue: 0.24)),
      size: CGSize(width: 338, height: 120),
      name: "liveactivity-lockscreen",
      dark: true
    )
    let expanded = VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label("解釈ポラリス1", systemImage: "timer")
          .font(.caption.bold())
        Spacer()
        ElapsedText(state: state)
          .font(.caption.bold())
          .monospacedDigit()
      }
      TimerExpandedBottomView(state: state)
    }
    .padding()
    .background(Color.black)
    .foregroundStyle(.white)
    try render(expanded, size: CGSize(width: 338, height: 160), name: "liveactivity-expanded", dark: true)

    let pausedState = TimerActivityAttributes.ContentState(
      isPaused: true,
      startEpochMs: (Date().timeIntervalSince1970 - 754) * 1000,
      accumulatedSeconds: 754,
      remainingCount: 5,
      doneMinutes: 30,
      totalMinutes: 260,
      taskId: "t2"
    )
    try render(
      TimerLockScreenView(materialName: "解釈ポラリス1", state: pausedState)
        .padding()
        .background(Color(red: 0.06, green: 0.09, blue: 0.24)),
      size: CGSize(width: 338, height: 120),
      name: "liveactivity-lockscreen-paused",
      dark: true
    )
    let pausedExpanded = VStack(alignment: .leading, spacing: 10) {
      HStack {
        Label("解釈ポラリス1", systemImage: "timer")
          .font(.caption.bold())
        Spacer()
        ElapsedText(state: pausedState)
          .font(.caption.bold())
          .monospacedDigit()
      }
      TimerExpandedBottomView(state: pausedState)
    }
    .padding()
    .background(Color.black)
    .foregroundStyle(.white)
    try render(pausedExpanded, size: CGSize(width: 338, height: 160), name: "liveactivity-expanded-paused", dark: true)
  }
}
