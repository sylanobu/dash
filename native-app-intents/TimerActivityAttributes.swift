import ActivityKit
import Foundation

// Phase 45: タイマー Live Activity の属性定義。
// ウィジェット拡張側 targets/widget/TimerActivityAttributes.swift および
// モジュール側 modules/dash-live-activity/ios/TimerActivityAttributes.swift と
// 型名・フィールドを完全に一致させること（ActivityKit は型名で照合する）。
struct TimerActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var isPaused: Bool
    /// 計測区間の開始時刻（epoch ms）。一時停止中は再開時に更新される
    var startEpochMs: Double
    /// 開始時刻より前に積み上がった経過秒（一時停止の累計）
    var accumulatedSeconds: Double
    var remainingCount: Int
    var doneMinutes: Int
    var totalMinutes: Int
    /// Phase 46: タスク開始タイマーのタスク ID（「完了」ボタン表示用。無ければ nil）
    var taskId: String?

    /// 経過表示の起点（一時停止分を差し引いた実効開始時刻）
    var effectiveStart: Date {
      Date(timeIntervalSince1970: (startEpochMs - accumulatedSeconds * 1000) / 1000)
    }

    var progress: Double {
      totalMinutes > 0 ? min(1, Double(doneMinutes) / Double(totalMinutes)) : 0
    }
  }

  var materialName: String
  /// Phase 48: 記録名（タスク名）。LA の題名「教材│内容」の内容側。
  /// 旧 Activity の復元を壊さないよう任意項目にする。
  var taskName: String?
}
