import Foundation

// アプリが App Group UserDefaults へ書くスナップショット（Phase 45 + Phase 46）。
// RN 側 src/lib/widgetSnapshot.ts の WidgetSnapshot と形を一致させること。
// Phase 46 の v2 追加フィールド（task の id 等、timer の recordId/taskId）は
// 任意項目として読むため、v1 スナップショットもそのまま読める。
// アプリ側 modules/dash-live-activity/ios/SnapshotModels.swift と同一実装。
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
