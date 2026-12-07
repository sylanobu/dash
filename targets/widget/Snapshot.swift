import Foundation

// Phase 45: アプリが App Group UserDefaults へ書くスナップショット。
// RN 側 src/lib/widgetSnapshot.ts の WidgetSnapshot と形を一致させること。
struct DashSnapshot: Codable {
  struct Task: Codable {
    var title: String
    var est: Int
    var done: Bool
  }

  struct Timer: Codable {
    /// "running" | "paused" | "idle"
    var state: String
    var materialName: String?
    var startEpochMs: Double?
    var accumulatedSeconds: Double?
  }

  var version: Int
  /// JST の日付 "YYYY-MM-DD"
  var date: String
  var updatedAtEpochMs: Double
  var tasks: [Task]
  var remainingCount: Int
  var remainingMinutes: Int
  var totalMinutes: Int
  var doneMinutes: Int
  var timer: Timer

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
