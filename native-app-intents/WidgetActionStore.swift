import ActivityKit
import Foundation
import UIKit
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
// - 拡張側 targets/widget/WidgetActionStore.swift とほぼ同一実装
//   （アプリ側だけ Live Activity の開始・更新・終了と開始バナーを行う）。

struct WidgetPendingAction: Codable {
  var actionId: String
  /// "toggle" | "timerStart" | "timerPause" | "timerResume" | "timerStop" | "addTask"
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
  /// 一時停止・再開: 区間合計 ms
  var accumulatedMs: Double?
  /// 一時停止: 閉じた区間の開始時刻
  var segmentStartedAtEpochMs: Double?
  var pausedAtEpochMs: Double?
  /// timerStop が一時停止中からの終了か（記録操作なし）
  var paused: Bool?
  /// addTask: 課題名
  var title: String?
  /// addTask: 提出期限 YYYY-MM-DD
  var dueDate: String?
  /// addTask: 目安時間（分）
  var estMinutes: Int?
  var createdAtEpochMs: Double
}

enum WidgetActionStore {
  private static let pendingKey = "dashWidgetPendingActions"
  private static let openAddKey = "dashOpenAddTask"
  private static let lock = NSLock()

  // MARK: - 公開操作

  static func isTimerRunning() -> Bool {
    DashSnapshot.load()?.timer.state == "running"
  }

  /// 計測中または一時停止中（コントロールトグルのオン状態）
  static func isTimerActive() -> Bool {
    DashSnapshot.load()?.timer.isActive == true
  }

  static func toggle(taskId: String, done: Bool) async {
    await flushQueue()
    await refreshFromServer()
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
    await sendAction(action)
  }

  static func startTimer(taskId: String?) async {
    await flushQueue()
    await refreshFromServer()
    // 一時停止中は、同じタスク（または指定なし）なら再開として扱う
    if let snap = DashSnapshot.load(), snap.timer.state == "paused" {
      if taskId == nil || taskId?.isEmpty == true || taskId == snap.timer.taskId {
        await resumeTimer()
      }
      return
    }
    var action: WidgetPendingAction?
    var startedSnap: DashSnapshot?
    var taskTitle = ""
    var taskMaterialId: String?
    var taskSubject: String?
    lock.lock()
    if var snap = DashSnapshot.load(), !snap.isStale(on: Date()),
       snap.timer.state == "idle" {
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
          taskId: task.id,
          name: task.title,
          materialId: task.materialId,
          material: task.material,
          subject: task.subject,
          segmentStartedAtEpochMs: now,
          accumulatedMs: 0,
          pausedAtEpochMs: nil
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
          accumulatedMs: 0,
          segmentStartedAtEpochMs: now,
          createdAtEpochMs: now
        )
        appendAction(a)
        action = a
        startedSnap = snap
        taskTitle = task.title
        taskMaterialId = task.materialId
        taskSubject = task.subject
      }
    }
    lock.unlock()
    guard let action, let startedSnap else { return }
    reloadAll()
    await onTimerStarted(startedSnap)
    _ = taskTitle
    _ = taskMaterialId
    _ = taskSubject
    await sendAction(action)
  }

  /// 一時停止: 現在区間の記録を閉じ、経過を凍結する（セグメントモデル）
  static func pauseTimer() async {
    await flushQueue()
    await refreshFromServer()
    var action: WidgetPendingAction?
    var pausedSnap: DashSnapshot?
    var recordId: String?
    lock.lock()
    if var snap = DashSnapshot.load(), snap.timer.state == "running" {
      let now = nowMs()
      let segmentStart = snap.timer.segmentStartMs
      let accumulated = snap.timer.accumulatedMsValue + max(0, now - segmentStart)
      recordId = snap.timer.recordId
      snap.timer.state = "paused"
      snap.timer.startEpochMs = segmentStart
      snap.timer.segmentStartedAtEpochMs = segmentStart
      snap.timer.accumulatedMs = accumulated
      snap.timer.accumulatedSeconds = accumulated / 1000
      snap.timer.pausedAtEpochMs = now
      snap.updatedAtEpochMs = now
      snap.save()
      if let recordId {
        let a = WidgetPendingAction(
          actionId: UUID().uuidString,
          kind: "timerPause",
          taskId: snap.timer.taskId,
          name: snap.timer.name ?? snap.timer.displayName,
          materialId: snap.timer.materialId,
          material: snap.timer.material,
          subject: snap.timer.subject,
          recordId: recordId,
          stoppedAtEpochMs: now,
          accumulatedMs: accumulated,
          segmentStartedAtEpochMs: segmentStart,
          pausedAtEpochMs: now,
          createdAtEpochMs: now
        )
        appendAction(a)
        action = a
      }
      pausedSnap = snap
    }
    lock.unlock()
    guard let pausedSnap else { return }
    reloadAll()
    await onTimerPaused(pausedSnap)
    guard let action else { return }
    await sendAction(action)
  }

  /// 再開: 新しい記録区間を始める（区間合計を引き継ぐ）
  static func resumeTimer() async {
    await flushQueue()
    await refreshFromServer()
    var action: WidgetPendingAction?
    var resumedSnap: DashSnapshot?
    var name = ""
    var materialId: String?
    var subject: String?
    lock.lock()
    if var snap = DashSnapshot.load(), !snap.isStale(on: Date()),
       snap.timer.state == "paused" {
      let now = nowMs()
      let tempId = "temp-w\(Int(now))"
      let accumulated = snap.timer.accumulatedMsValue
      name = snap.timer.name ?? snap.timer.displayName
      materialId = snap.timer.materialId
      subject = snap.timer.subject
      snap.timer.state = "running"
      snap.timer.name = name
      snap.timer.startEpochMs = now
      snap.timer.segmentStartedAtEpochMs = now
      snap.timer.accumulatedMs = accumulated
      snap.timer.accumulatedSeconds = accumulated / 1000
      snap.timer.pausedAtEpochMs = nil
      snap.timer.recordId = tempId
      snap.updatedAtEpochMs = now
      snap.save()
      let a = WidgetPendingAction(
        actionId: UUID().uuidString,
        kind: "timerResume",
        taskId: snap.timer.taskId,
        name: name,
        materialId: materialId,
        material: snap.timer.material,
        subject: subject,
        tempId: tempId,
        startedAtEpochMs: now,
        accumulatedMs: accumulated,
        segmentStartedAtEpochMs: now,
        createdAtEpochMs: now
      )
      appendAction(a)
      action = a
      resumedSnap = snap
    }
    lock.unlock()
    guard let action, let resumedSnap else { return }
    reloadAll()
    await onTimerResumed(resumedSnap)
    _ = name
    _ = materialId
    _ = subject
    // 409 のときは保留に残す（sendAction 側で判定）: 一時停止の停止送信が
    // 未達で旧区間が開いたままの可能性があるため、順序を保って再送する
    await sendAction(action)
  }

  static func stopTimer() async {
    await flushQueue()
    await refreshFromServer()
    var action: WidgetPendingAction?
    var recordId: String?
    var wasPaused = false
    lock.lock()
    if var snap = DashSnapshot.load(), snap.timer.isActive {
      recordId = snap.timer.recordId
      wasPaused = snap.timer.isPaused
      let now = nowMs()
      let pausedAt = snap.timer.pausedAtEpochMs ?? now
      let accumulated = snap.timer.accumulatedMsValue
      snap.timer = DashSnapshot.Timer(state: "idle")
      snap.updatedAtEpochMs = now
      snap.save()
      if let recordId {
        let a = WidgetPendingAction(
          actionId: UUID().uuidString,
          kind: "timerStop",
          recordId: recordId,
          // 一時停止中は区間が一時停止時刻で閉じ済みのため、その時刻を残す
          stoppedAtEpochMs: wasPaused ? pausedAt : now,
          accumulatedMs: accumulated,
          pausedAtEpochMs: wasPaused ? pausedAt : nil,
          paused: wasPaused,
          createdAtEpochMs: now
        )
        appendAction(a)
        action = a
      }
    }
    lock.unlock()
    reloadAll()
    await onTimerStopped()
    // 一時停止中の終了もサーバーへ送る（区間は閉じ済みだがタイマー状態を idle へ寄せる）
    guard let action else { return }
    _ = recordId
    _ = wasPaused
    await sendAction(action)
  }

  static func completeCurrentTask() async {
    let taskId = DashSnapshot.load()?.timer.taskId
    if let taskId, !taskId.isEmpty {
      await toggle(taskId: taskId, done: true)
    }
    await stopTimer()
  }

  /// ショートカットからの課題追加。送信できたら true、保留に積んだら false
  static func addTask(title: String, dueDate: String?, estMinutes: Int?) async -> Bool {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return false }
    let action = WidgetPendingAction(
      actionId: UUID().uuidString,
      kind: "addTask",
      title: trimmed,
      dueDate: dueDate,
      estMinutes: estMinutes,
      createdAtEpochMs: nowMs()
    )
    lock.lock()
    appendAction(action)
    lock.unlock()
    let status = await sendAction(action)
    return status == 200
  }

  /// 今日の残りタスクの要約（ショートカットの応答用）
  static func todayTasksSummary() async -> String {
    await flushQueue()
    guard let snap = await WidgetServer.loadForDisplay() else {
      return "今日のタスクを取得できませんでした"
    }
    return summaryText(total: snap.tasks.count, remaining: snap.remainingTasks.map(\.title))
  }

  private static func summaryText(total: Int, remaining: [String]) -> String {
    if total == 0 { return "今日のタスクはありません" }
    if remaining.isEmpty { return "今日のタスクはすべて終わりました" }
    let shown = remaining.prefix(5).joined(separator: "、")
    var text = "今日の残りタスクは\(remaining.count)件です：\(shown)"
    if remaining.count > 5 {
      text += "、ほか\(remaining.count - 5)件"
    }
    return text
  }

  /// コントロールセンターの「課題追加」: アプリ起動時に追加フォームを開く目印
  static func requestOpenAddTask() {
    let value = String(Int(nowMs()))
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(value, forKey: openAddKey)
    }
    Task {
      _ = await WidgetServer.postAction([
        "kind": "openAdd",
        "actionId": UUID().uuidString,
      ])
    }
  }

  // MARK: - Live Activity フック（アプリ側の実体。LiveActivityIntent 経由で動く）

  static func onTimerStarted(_ snap: DashSnapshot) async {
    await requestOrUpdateActivity(snap: snap, isPaused: false, replace: true)
    await postTimerStartBanner(snap: snap)
  }

  static func onTimerPaused(_ snap: DashSnapshot) async {
    await requestOrUpdateActivity(snap: snap, isPaused: true, replace: false)
  }

  static func onTimerResumed(_ snap: DashSnapshot) async {
    // 再開では開始バナーを出さない（新規セッション開始時のみ）
    await requestOrUpdateActivity(snap: snap, isPaused: false, replace: false)
  }

  static func onTimerStopped() async {
    for activity in Activity<TimerActivityAttributes>.activities {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    removeTimerStartBanner()
  }

  private static func activityState(
    snap: DashSnapshot,
    isPaused: Bool
  ) -> TimerActivityAttributes.ContentState {
    TimerActivityAttributes.ContentState(
      isPaused: isPaused,
      startEpochMs: snap.timer.segmentStartMs,
      accumulatedSeconds: snap.timer.accumulatedMsValue / 1000,
      remainingCount: snap.remainingCount,
      doneMinutes: snap.doneMinutes,
      totalMinutes: snap.totalMinutes,
      taskId: snap.timer.taskId
    )
  }

  private static func requestOrUpdateActivity(
    snap: DashSnapshot,
    isPaused: Bool,
    replace: Bool
  ) async {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let state = activityState(snap: snap, isPaused: isPaused)
    if !replace, let activity = Activity<TimerActivityAttributes>.activities.first {
      await activity.update(ActivityContent(state: state, staleDate: nil))
      return
    }
    for activity in Activity<TimerActivityAttributes>.activities {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
    let attributes = TimerActivityAttributes(materialName: snap.timer.displayName, taskName: snap.timer.name)
    _ = try? Activity.request(
      attributes: attributes,
      content: ActivityContent(state: state, staleDate: nil),
      pushType: nil
    )
  }

  /// タイマー開始バナー（前面表示中・設定 OFF・許可なしでは出さない）
  private static func postTimerStartBanner(snap: DashSnapshot) async {
    guard WidgetServer.timerStartNotifyEnabled else { return }
    let appState = await MainActor.run { UIApplication.shared.applicationState }
    guard appState != .active else { return }
    let granted = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
      UNUserNotificationCenter.current().getNotificationSettings { settings in
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
          continuation.resume(returning: true)
        default:
          continuation.resume(returning: false)
        }
      }
    }
    guard granted else { return }
    let content = UNMutableNotificationContent()
    content.title = "タイマー開始"
    content.body = snap.timer.name ?? snap.timer.displayName
    content.sound = nil
    content.threadIdentifier = "dash-timer"
    let request = UNNotificationRequest(
      identifier: "dash-timer-start",
      content: content,
      trigger: nil
    )
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
      UNUserNotificationCenter.current().add(request) { _ in
        continuation.resume()
      }
    }
  }

  private static func removeTimerStartBanner() {
    let center = UNUserNotificationCenter.current()
    center.removeDeliveredNotifications(withIdentifiers: ["dash-timer-start"])
    center.removePendingNotificationRequests(withIdentifiers: ["dash-timer-start"])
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
    if #available(iOS 18.0, *) {
      ControlCenter.shared.reloadAllControls()
    }
  }

  private static func updateBadge(_ remaining: Int) {
    guard WidgetServer.badgeEnabled else { return }
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { settings in
      guard settings.badgeSetting == .enabled else { return }
      center.setBadgeCount(remaining) { _ in }
    }
  }

  // MARK: - 保留キュー（自コンテナ）とサーバー送信

  private static func loadQueue() -> [WidgetPendingAction] {
    guard let json = UserDefaults.standard.string(forKey: pendingKey),
          let data = json.data(using: .utf8),
          let actions = try? JSONDecoder().decode([WidgetPendingAction].self, from: data) else {
      return []
    }
    return actions
  }

  private static func saveQueue(_ actions: [WidgetPendingAction]) {
    if actions.isEmpty {
      UserDefaults.standard.removeObject(forKey: pendingKey)
      return
    }
    guard let data = try? JSONEncoder().encode(actions),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    UserDefaults.standard.set(json, forKey: pendingKey)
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

  /// 保留アクションをサーバー送信用の body へ変換する
  private static func actionBody(_ a: WidgetPendingAction) -> [String: Any] {
    var body: [String: Any] = ["kind": a.kind, "actionId": a.actionId]
    switch a.kind {
    case "toggle":
      body["id"] = a.taskId ?? ""
      body["done"] = a.done ?? true
    case "timerStart", "timerResume":
      body["taskId"] = a.taskId ?? ""
      body["name"] = a.name ?? "学習"
      if let materialId = a.materialId { body["materialId"] = materialId }
      body["material"] = a.material ?? ""
      body["subject"] = a.subject ?? ""
      body["startedAtEpochMs"] = a.startedAtEpochMs ?? a.createdAtEpochMs
      body["accumulatedMs"] = a.accumulatedMs ?? 0
    case "timerPause":
      body["recordId"] = a.recordId ?? ""
      body["taskId"] = a.taskId ?? ""
      body["name"] = a.name ?? "学習"
      if let materialId = a.materialId { body["materialId"] = materialId }
      body["material"] = a.material ?? ""
      body["subject"] = a.subject ?? ""
      body["stoppedAtEpochMs"] = a.stoppedAtEpochMs ?? a.createdAtEpochMs
      body["accumulatedMs"] = a.accumulatedMs ?? 0
      body["segmentStartedAtEpochMs"] = a.segmentStartedAtEpochMs ?? 0
    case "timerStop":
      body["recordId"] = a.recordId ?? ""
      body["stoppedAtEpochMs"] = a.stoppedAtEpochMs ?? a.createdAtEpochMs
      body["paused"] = a.paused ?? false
    case "addTask":
      body["title"] = a.title ?? ""
      body["due"] = a.dueDate ?? ""
      body["date"] = ""
      body["est"] = a.estMinutes ?? 0
    default:
      break
    }
    return body
  }

  /// 1件送信する。200 でキューから外し、タイマー開始系は実 recordId を採用する。
  /// timerStart の 409（別記録が計測中）は落とし、timerResume の 409 は残す。
  /// 戻り値は HTTP ステータス（送信できなければ 0）。
  @discardableResult
  static func sendAction(_ action: WidgetPendingAction) async -> Int {
    let (status, json) = await WidgetServer.postAction(actionBody(action))
    if status == 200 {
      if (action.kind == "timerStart" || action.kind == "timerResume"),
         let realId = json?["recordId"] as? String, let tempId = action.tempId {
        lock.lock()
        if var snap = DashSnapshot.load(), snap.timer.recordId == tempId {
          snap.timer.recordId = realId
          snap.updatedAtEpochMs = nowMs()
          snap.save()
        }
        // 後続の保留アクション（一時停止・終了）が temp ID を指していたら実IDへ寄せる
        var queue = loadQueue().filter { $0.actionId != action.actionId }
        for i in queue.indices where queue[i].recordId == tempId {
          queue[i].recordId = realId
        }
        saveQueue(queue)
        lock.unlock()
        reloadAll()
      } else {
        removeAction(action.actionId)
      }
    } else if status == 409 && action.kind == "timerStart" {
      // サーバー側で別の記録が計測中。次回取得で真値へ寄せるため落とす
      removeAction(action.actionId)
    }
    return status
  }

  /// 保留キューを順序どおりに流す。失敗したらそこで止める（順序維持）。
  /// 操作前にサーバー最新へ寄せる（古いキャッシュでの操作を防ぐ）
  private static func refreshFromServer() async {
    _ = await WidgetServer.refresh()
  }

  static func flushQueue() async {
    let queue = loadQueue()
    for action in queue {
      let status = await sendAction(action)
      if status == 200 { continue }
      if status == 409 && action.kind == "timerStart" { continue }
      break
    }
  }

}
