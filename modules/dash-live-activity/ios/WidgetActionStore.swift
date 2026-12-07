import ActivityKit
import Foundation
import UserNotifications
import WidgetKit

// Phase 46: ウィジェット直接操作の実行部（楽観更新＋保留キュー＋API 試行）。
//
// - Intent はスナップショットへ楽観変更を反映して再描画し、アクションを
//   App Group の保留キュー（dashWidgetPendingActions）へ積んだうえで、
//   その場で API 送信も試みる（短いタイムアウト）。
// - 送信できなかった分はアプリがフォアグラウンド復帰時に
//   offlineQueue の runMutation へ流す。タイマー開始の応答喪失は
//   実開始時刻つきキューでアプリ側の採用ロジックが二重開始を防ぐ。
// - アプリ側 modules/dash-live-activity/ios/WidgetActionStore.swift と
//   ほぼ同一実装（アプリ側だけ Live Activity の開始・終了を行う）。

struct WidgetPendingAction: Codable {
  var actionId: String
  /// "toggle" | "timerStart" | "timerStop"
  var kind: String
  var taskId: String?
  var done: Bool?
  var name: String?
  var materialId: String?
  var material: String?
  var subject: String?
  var tempId: String?
  var startedAtEpochMs: Double?
  var recordId: String?
  var stoppedAtEpochMs: Double?
  var createdAtEpochMs: Double
}

private struct WidgetAuth: Codable {
  var token: String
  var apiBase: String
  var badge: Bool?
}

enum WidgetActionStore {
  private static let pendingKey = "dashWidgetPendingActions"
  private static let authKey = "dashWidgetAuth"
  private static let lock = NSLock()

  // MARK: - 公開操作

  static func isTimerRunning() -> Bool {
    DashSnapshot.load()?.timer.state == "running"
  }

  static func toggle(taskId: String, done: Bool) async {
    guard !taskId.isEmpty else { return }
    var action: WidgetPendingAction?
    var remaining = 0
    lock.lock()
    if var snap = DashSnapshot.load(),
       let idx = snap.tasks.firstIndex(where: { $0.id == taskId }) {
      snap.tasks[idx].done = done
      snap.recomputeCounts()
      snap.updatedAtEpochMs = nowMs()
      snap.save()
      remaining = snap.remainingCount
      let a = WidgetPendingAction(
        actionId: UUID().uuidString,
        kind: "toggle",
        taskId: taskId,
        done: done,
        createdAtEpochMs: nowMs()
      )
      appendAction(a)
      action = a
    }
    lock.unlock()
    guard let action else { return }
    reloadAll()
    updateBadge(remaining)
    let (status, _) = await post(path: "/api/toggle", body: ["id": taskId, "done": done])
    if status == 200 {
      removeAction(action.actionId)
    }
  }

  static func startTimer(taskId: String?) async {
    var action: WidgetPendingAction?
    var startedSnap: DashSnapshot?
    var taskTitle = ""
    var taskMaterialId: String?
    lock.lock()
    if var snap = DashSnapshot.load(), !snap.isStale(on: Date()),
       snap.timer.state != "running" {
      let task: DashSnapshot.Task?
      if let taskId, !taskId.isEmpty {
        task = snap.tasks.first(where: { $0.id == taskId && !$0.done })
      } else {
        task = snap.remainingTasks.first
      }
      if let task {
        let now = nowMs()
        let tempId = "temp-w\(Int(now))"
        snap.timer = DashSnapshot.Timer(
          state: "running",
          materialName: materialName(of: task),
          startEpochMs: now,
          accumulatedSeconds: 0,
          recordId: tempId,
          taskId: task.id
        )
        snap.updatedAtEpochMs = now
        snap.save()
        let a = WidgetPendingAction(
          actionId: UUID().uuidString,
          kind: "timerStart",
          taskId: task.id,
          name: task.title,
          materialId: task.materialId,
          material: task.material,
          subject: task.subject,
          tempId: tempId,
          startedAtEpochMs: now,
          createdAtEpochMs: now
        )
        appendAction(a)
        action = a
        startedSnap = snap
        taskTitle = task.title
        taskMaterialId = task.materialId
      }
    }
    lock.unlock()
    guard let action, let startedSnap else { return }
    reloadAll()
    await onTimerStarted(startedSnap)
    var body: [String: Any] = ["name": taskTitle]
    if let taskMaterialId { body["materialId"] = taskMaterialId }
    let (status, json) = await post(path: "/api/record/start", body: body)
    if status == 200, let realId = json?["id"] as? String {
      lock.lock()
      if var snap = DashSnapshot.load(), snap.timer.recordId == action.tempId {
        snap.timer.recordId = realId
        snap.updatedAtEpochMs = nowMs()
        snap.save()
      }
      removeActionLocked(action.actionId)
      lock.unlock()
      reloadAll()
    } else if status == 409 {
      // サーバー側で別の記録が計測中。アプリ再同期で真値へ寄せるため落とす
      removeAction(action.actionId)
    }
  }

  static func stopTimer() async {
    var action: WidgetPendingAction?
    var recordId: String?
    lock.lock()
    if var snap = DashSnapshot.load(), snap.timer.state == "running" || snap.timer.state == "paused" {
      recordId = snap.timer.recordId
      let now = nowMs()
      snap.timer = DashSnapshot.Timer(state: "idle")
      snap.updatedAtEpochMs = now
      snap.save()
      if let recordId {
        let a = WidgetPendingAction(
          actionId: UUID().uuidString,
          kind: "timerStop",
          recordId: recordId,
          stoppedAtEpochMs: now,
          createdAtEpochMs: now
        )
        appendAction(a)
        action = a
      }
    }
    lock.unlock()
    reloadAll()
    await onTimerStopped()
    guard let action, let recordId, !recordId.hasPrefix("temp-") else { return }
    let (status, _) = await post(path: "/api/record/stop", body: ["id": recordId])
    if status == 200 {
      removeAction(action.actionId)
    }
  }

  static func completeCurrentTask() async {
    let taskId = DashSnapshot.load()?.timer.taskId
    if let taskId, !taskId.isEmpty {
      await toggle(taskId: taskId, done: true)
    }
    await stopTimer()
  }

  // MARK: - Live Activity フック（アプリ側の実体。LiveActivityIntent 経由で動く）

  static func onTimerStarted(_ snap: DashSnapshot) async {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    for activity in Activity<TimerActivityAttributes>.activities {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    let attributes = TimerActivityAttributes(materialName: snap.timer.materialName ?? "学習")
    let state = TimerActivityAttributes.ContentState(
      isPaused: false,
      startEpochMs: snap.timer.startEpochMs ?? nowMs(),
      accumulatedSeconds: snap.timer.accumulatedSeconds ?? 0,
      remainingCount: snap.remainingCount,
      doneMinutes: snap.doneMinutes,
      totalMinutes: snap.totalMinutes,
      taskId: snap.timer.taskId
    )
    _ = try? Activity.request(
      attributes: attributes,
      content: ActivityContent(state: state, staleDate: nil),
      pushType: nil
    )
  }

  static func onTimerStopped() async {
    for activity in Activity<TimerActivityAttributes>.activities {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }

  // MARK: - 内部

  private static func nowMs() -> Double {
    Date().timeIntervalSince1970 * 1000
  }

  private static func materialName(of task: DashSnapshot.Task) -> String {
    if let material = task.material, !material.isEmpty { return material }
    return task.title
  }

  private static func reloadAll() {
    WidgetCenter.shared.reloadAllTimelines()
    ControlCenter.shared.reloadAllControls()
  }

  private static func updateBadge(_ remaining: Int) {
    guard loadAuth()?.badge != false else { return }
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { settings in
      guard settings.badgeSetting == .enabled else { return }
      center.setBadgeCount(remaining) { _ in }
    }
  }

  private static func loadAuth() -> WidgetAuth? {
    for id in AppGroupResolver.candidateIDs() {
      guard let json = UserDefaults(suiteName: id)?.string(forKey: authKey),
            let data = json.data(using: .utf8),
            let auth = try? JSONDecoder().decode(WidgetAuth.self, from: data) else {
        continue
      }
      return auth
    }
    return nil
  }

  private static func loadQueue() -> [WidgetPendingAction] {
    for id in AppGroupResolver.candidateIDs() {
      guard let json = UserDefaults(suiteName: id)?.string(forKey: pendingKey),
            let data = json.data(using: .utf8),
            let actions = try? JSONDecoder().decode([WidgetPendingAction].self, from: data) else {
        continue
      }
      return actions
    }
    return []
  }

  private static func saveQueue(_ actions: [WidgetPendingAction]) {
    if actions.isEmpty {
      for id in AppGroupResolver.candidateIDs() {
        UserDefaults(suiteName: id)?.removeObject(forKey: pendingKey)
      }
      return
    }
    guard let data = try? JSONEncoder().encode(actions),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(json, forKey: pendingKey)
    }
  }

  /// lock 保持中に呼ぶこと
  private static func appendAction(_ action: WidgetPendingAction) {
    var queue = loadQueue()
    queue.append(action)
    saveQueue(queue)
  }

  /// lock 保持中に呼ぶこと
  private static func removeActionLocked(_ actionId: String) {
    saveQueue(loadQueue().filter { $0.actionId != actionId })
  }

  private static func removeAction(_ actionId: String) {
    lock.lock()
    removeActionLocked(actionId)
    lock.unlock()
  }

  /// API へ POST する。戻り値は (HTTP ステータス, JSON)。失敗時は (0, nil)
  private static func post(path: String, body: [String: Any]) async -> (Int, [String: Any]?) {
    guard let auth = loadAuth(),
          let url = URL(string: auth.apiBase + path),
          let data = try? JSONSerialization.data(withJSONObject: body) else {
      return (0, nil)
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 8
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(auth.token)", forHTTPHeaderField: "Authorization")
    request.httpBody = data
    do {
      let (responseData, response) = try await URLSession.shared.data(for: request)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      let json = (try? JSONSerialization.jsonObject(with: responseData)) as? [String: Any]
      return (status, json)
    } catch {
      return (0, nil)
    }
  }
}
