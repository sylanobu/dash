import Foundation

// アプリが App Group UserDefaults へ書くスナップショット（Phase 45 + Phase 46）。
// RN 側 src/lib/widgetSnapshot.ts の WidgetSnapshot と形を一致させること。
// Phase 46 の v2 追加フィールド（task の id 等、timer の recordId/taskId）は
// 任意項目として読むため、v1 スナップショットもそのまま読める。
// アプリ側 native-app-intents/SnapshotModels.swift と同一実装。
struct DashSnapshot: Codable {
  struct Task: Codable {
    var id: String?
    var title: String
    // 目安時間は小数で来ても壊れないよう Double で受けて丸める
    var estValue: Double
    var done: Bool
    var materialId: String?
    var material: String?
    var subject: String?

    var est: Int { Int(estValue.rounded()) }

    enum CodingKeys: String, CodingKey {
      case id
      case title
      case estValue = "est"
      case done
      case materialId
      case material
      case subject
    }
  }

  struct Timer: Codable {
    /// "running" | "paused" | "idle"
    var state: String
    var materialName: String?
    var startEpochMs: Double?
    var accumulatedSeconds: Double?
    /// Phase 46: 計測中記録の ID（未送信時は temp- で始まる一時 ID）
    var recordId: String?
    /// Phase 46: タスク開始タイマーのタスク ID
    var taskId: String?
    /// Phase 46（一時停止対応）: 記録名・教材・科目（再開で同じ区間を作るため）
    var name: String?
    var materialId: String?
    var material: String?
    var subject: String?
    /// 現在区間の開始時刻（epoch ms）
    var segmentStartedAtEpochMs: Double?
    /// 完了済み区間の合計 ms（一時停止中は全区間の合計＝凍結した経過）
    var accumulatedMs: Double?
    var pausedAtEpochMs: Double?

    var isActive: Bool { state == "running" || state == "paused" }
    var isPaused: Bool { state == "paused" }

    /// 区間合計 ms（旧フィールド accumulatedSeconds へフォールバック）
    var accumulatedMsValue: Double {
      accumulatedMs ?? (accumulatedSeconds ?? 0) * 1000
    }

    /// 現在区間の開始時刻 ms（旧フィールド startEpochMs へフォールバック）
    var segmentStartMs: Double {
      segmentStartedAtEpochMs ?? startEpochMs ?? 0
    }

    /// 経過表示の起点（区間合計を差し引いた実効開始時刻）
    var effectiveStartDate: Date {
      Date(timeIntervalSince1970: (segmentStartMs - accumulatedMsValue) / 1000)
    }

    /// 表示時刻での経過秒（一時停止中は凍結）
    func elapsedSeconds(at date: Date) -> Double {
      switch state {
      case "running":
        return accumulatedMsValue / 1000
          + max(0, date.timeIntervalSince1970 - segmentStartMs / 1000)
      case "paused":
        return accumulatedMsValue / 1000
      default:
        return 0
      }
    }

    var displayName: String {
      if let materialName, !materialName.isEmpty { return materialName }
      if let material, !material.isEmpty { return material }
      if let name, !name.isEmpty { return name }
      return "学習"
    }
  }

  struct Event: Codable {
    var id: String
    var title: String
    var startISO: String
    var endISO: String
    var allDay: Bool
    var location: String?
    var calendarName: String

    var startDate: Date? { DashSnapshot.parseISODate(startISO) }
    var endDate: Date? { DashSnapshot.parseISODate(endISO) }
  }

  var version: Int
  /// JST の日付 "YYYY-MM-DD"
  var date: String
  var updatedAtEpochMs: Double
  var tasks: [Task]
  var remainingCount: Int
  var remainingMinutesValue: Double
  var totalMinutesValue: Double
  var doneMinutesValue: Double
  var timer: Timer
  /// Phase 46: 今日の予定（生活ブロック除く）。旧スナップショットでは欠ける
  var events: [Event]?
  /// Phase 46: 試験カウントダウン（旧スナップショットでは欠ける）
  var examName: String? = nil
  var examDateISO: String? = nil

  var todaysEvents: [Event] { events ?? [] }

  var examNameValue: String {
    if let examName, !examName.isEmpty { return examName }
    return "共テ体験受験"
  }

  var examDateValue: String {
    if let examDateISO, DashSnapshot.parseISODate(examDateISO) != nil {
      return String(examDateISO.prefix(10))
    }
    return "2027-01-17"
  }

  /// 表示日（JST）から試験日までの日数。当日 0、終了後マイナス
  func examDaysRemaining(at date: Date) -> Int {
    let today = DashSnapshot.jstDateString(date)
    guard let from = DashSnapshot.parseISODate(today),
          let to = DashSnapshot.parseISODate(examDateValue) else {
      return 0
    }
    return Int((to.timeIntervalSince1970 - from.timeIntervalSince1970) / 86400)
  }

  func examCountdownText(at date: Date) -> String {
    let days = examDaysRemaining(at: date)
    if days > 0 { return "あと\(days)日" }
    if days == 0 { return "当日" }
    return "終了"
  }

  /// 終了していない予定（表示時刻基準。終日は先頭の並びを保つ）
  func remainingEvents(at date: Date) -> [Event] {
    todaysEvents.filter { event in
      guard let end = event.endDate else { return false }
      return end > date
    }
  }

  /// 時刻つきの残り予定（開始順）
  func upcomingTimedEvents(at date: Date) -> [Event] {
    remainingEvents(at: date)
      .filter { !$0.allDay }
      .sorted { ($0.startDate ?? .distantFuture) < ($1.startDate ?? .distantFuture) }
  }

  var allDayEvents: [Event] {
    todaysEvents.filter { $0.allDay }
  }

  /// 次の予定（進行中の予定があればそれ）
  func nextEvent(at date: Date) -> Event? {
    upcomingTimedEvents(at: date).first
  }

  static func parseISODate(_ iso: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    if let date = formatter.date(from: iso) { return date }
    // 日付のみ（終日）は JST の0時として読む
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let parts = iso.prefix(10).split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return nil }
    return cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
  }

  static func hhmm(_ date: Date) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.hour, .minute], from: date)
    return String(format: "%d:%02d", c.hour ?? 0, c.minute ?? 0)
  }

  var remainingMinutes: Int { Int(remainingMinutesValue.rounded()) }
  var totalMinutes: Int { Int(totalMinutesValue.rounded()) }
  var doneMinutes: Int { Int(doneMinutesValue.rounded()) }

  enum CodingKeys: String, CodingKey {
    case version
    case date
    case updatedAtEpochMs
    case tasks
    case remainingCount
    case remainingMinutesValue = "remainingMinutes"
    case totalMinutesValue = "totalMinutes"
    case doneMinutesValue = "doneMinutes"
    case timer
    case events
    case examName
    case examDateISO
  }

  var remainingTasks: [Task] {
    tasks.filter { !$0.done }
  }

  var progress: Double {
    if totalMinutes > 0 {
      return min(1, Double(doneMinutes) / Double(totalMinutes))
    }
    return remainingCount == 0 ? 1 : 0
  }

  /// スナップショットの日付が表示日の JST 日付と違う（古い数字を出さない）
  func isStale(on date: Date) -> Bool {
    self.date != DashSnapshot.jstDateString(date)
  }

  /// タスクの done 変更後に件数・目安分を数え直す（Phase 46 の楽観更新用）
  mutating func recomputeCounts() {
    remainingCount = tasks.filter { !$0.done }.count
    remainingMinutesValue = Double(tasks.filter { !$0.done }.reduce(0) { $0 + $1.est })
    totalMinutesValue = Double(tasks.reduce(0) { $0 + $1.est })
    doneMinutesValue = Double(tasks.filter { $0.done }.reduce(0) { $0 + $1.est })
  }

  static func jstDateString(_ date: Date) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.year, .month, .day], from: date)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
  }

  static func nextMidnightJst(after date: Date) -> Date {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let start = cal.startOfDay(for: date)
    return cal.date(byAdding: .day, value: 1, to: start) ?? date.addingTimeInterval(3600)
  }

  static func load() -> DashSnapshot? {
    for id in AppGroupResolver.candidateIDs() {
      guard let defaults = UserDefaults(suiteName: id),
            let json = defaults.string(forKey: "dashWidgetSnapshot"),
            let data = json.data(using: .utf8),
            let snap = try? JSONDecoder().decode(DashSnapshot.self, from: data) else {
        continue
      }
      return snap
    }
    return nil
  }

  /// Phase 46: ウィジェット側の楽観更新を全候補の App Group へ書く
  func save() {
    var copy = self
    copy.version = 2
    guard let data = try? JSONEncoder().encode(copy),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(json, forKey: "dashWidgetSnapshot")
    }
  }
}

func formatMinutesJa(_ minutes: Int) -> String {
  if minutes <= 0 { return "0分" }
  let h = minutes / 60
  let m = minutes % 60
  if h == 0 { return "\(m)分" }
  if m == 0 { return "\(h)時間" }
  return "\(h)時間\(m)分"
}

func formatElapsed(_ seconds: Double) -> String {
  let s = max(0, Int(seconds))
  let h = s / 3600
  let m = (s % 3600) / 60
  let sec = s % 60
  if h > 0 {
    return String(format: "%d:%02d:%02d", h, m, sec)
  }
  return String(format: "%d:%02d", m, sec)
}
