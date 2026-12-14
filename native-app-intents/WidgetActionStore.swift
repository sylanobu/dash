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
  /// flushQueue の直列化用チェーン（Intent とタイムライン取得が
  /// 同じキューを並行送信すると開始が二重実行され複製記録になる）
  private static var flushChain: Task<Void, Never>?

  // MARK: - 公開操作

  static func isTimerRunning() -> Bool {
    DashSnapshot.load()?.timer.state == "running"
  }

  /// 計測中または一時停止中（コントロールトグルのオン状態）
  static func isTimerActive() -> Bool {
    DashSnapshot.load()?.timer.isActive == true
  }

  static func toggle(taskId: String, done: Bool) async {
    guard !taskId.isEmpty else { return }
    // 即時描画: 先に App Group の表示を変えて再描画し、送信は後ろで行う。
    // ローカルにタスクが無いときだけ最新化してからもう一度試す
    if await applyToggle(taskId: taskId, done: done) { return }
    await refreshFromServer()
    _ = await applyToggle(taskId: taskId, done: done)
  }

  private static func applyToggle(taskId: String, done: Bool) async -> Bool {
    var action: WidgetPendingAction?
    var remaining = 0
    lock.withLock {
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
    }
    guard let action else { return false }
    reloadAll()
    updateBadge(remaining)
    await flushQueue()
    reloadAll()
    return true
  }

  static func startTimer(taskId: String?) async {
    // 即時描画: App Group の表示を先に変える。使えないときだけ最新化する
    if DashSnapshot.load() == nil || DashSnapshot.load()?.isStale(on: Date()) == true {
      await refreshFromServer()
    }
    var action: WidgetPendingAction?
    var startedSnap: DashSnapshot?
    var taskTitle = ""
    var taskMaterialId: String?
    var taskSubject: String?
    lock.withLock {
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
                // タスク自体が教材（教材 ID＝タスク ID）のとき教材名は
                // タスク名。一覧表示用の親名をタイマーへ持ち込まない
                material: task.materialId == task.id ? task.title : task.material,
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
    }
    guard let action, let startedSnap else { return }
    reloadAll()
    await onTimerStarted(startedSnap)
    _ = taskTitle
    _ = taskMaterialId
    _ = taskSubject
    await flushQueue()
    reloadAll()
  }

  static func stopTimer() async {
    // 即時描画: 先にローカル表示を終了へ変えて再描画し、送信は後ろで行う
    var action: WidgetPendingAction?
    var recordId: String?
    var wasPaused = false
    lock.withLock {
          if var snap = DashSnapshot.load(), snap.timer.isActive {
            recordId = snap.timer.recordId
            wasPaused = snap.timer.legacyPaused == true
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
    }
    reloadAll()
    await onTimerStopped()
    guard action != nil else { return }
    _ = recordId
    _ = wasPaused
    await flushQueue()
    reloadAll()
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
    lock.withLock {
          appendAction(action)
    }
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
    // タスク自体が教材のとき教材名はタスク名（親名を出さない）
    if task.materialId == task.id { return task.title }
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

  // MARK: - 保留キュー（App Group 主経路）とサーバー送信
  //
  // キューは App Group の全候補 suite へ書く。アプリがフォアグラウンド
  // 復帰時に読み取って offlineQueue へ流す。サーバー送信（sendAction）は
  // アプリ未起動でも真値へ寄せるための加速経路で、成功した分は
  // キューから外れる。読み取りは全候補＋サーバー型時代の自コンテナ
  // キューを actionId で重複排除して統合する。

  static func hasPendingActions() -> Bool {
    !loadQueue().isEmpty
  }

  private static func loadQueue() -> [WidgetPendingAction] {
    var seen: Set<String> = []
    var merged: [WidgetPendingAction] = []
    func ingest(_ json: String?) {
      guard let json, let data = json.data(using: .utf8),
            let actions = try? JSONDecoder().decode([WidgetPendingAction].self, from: data) else {
        return
      }
      for action in actions where !seen.contains(action.actionId) {
        seen.insert(action.actionId)
        merged.append(action)
      }
    }
    for id in AppGroupResolver.candidateIDs() {
      ingest(UserDefaults(suiteName: id)?.string(forKey: pendingKey))
    }
    // サーバー型時代に自コンテナへ積まれた分を引き継ぐ
    ingest(UserDefaults.standard.string(forKey: pendingKey))
    return merged.sorted { $0.createdAtEpochMs < $1.createdAtEpochMs }
  }

  private static func saveQueue(_ actions: [WidgetPendingAction]) {
    UserDefaults.standard.removeObject(forKey: pendingKey)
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
    lock.withLock {
          removeActionLocked(actionId)
    }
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
        adoptRealRecordId(tempId: tempId, realId: realId, actionId: action.actionId)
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

  /// temp ID を実 recordId へ寄せる（同期関数。async 文脈で NSLock を
  /// 直接 lock/unlock すると Swift 6 でエラーになるため分離する）
  private static func adoptRealRecordId(tempId: String, realId: String, actionId: String) {
    lock.withLock {
      if var snap = DashSnapshot.load(), snap.timer.recordId == tempId {
        snap.timer.recordId = realId
        snap.updatedAtEpochMs = nowMs()
        snap.save()
      }
      // 後続の保留アクション（一時停止・終了）が temp ID を指していたら実IDへ寄せる
      var queue = loadQueue().filter { $0.actionId != actionId }
      for i in queue.indices where queue[i].recordId == tempId {
        queue[i].recordId = realId
      }
      saveQueue(queue)
    }
  }

  /// 操作前に表示スナップショットを最新へ寄せる。App Group 主経路のため
  /// 通常はサーバー往復なしで即返る（古い・無いときだけサーバー取得）。
  private static func refreshFromServer() async {
    _ = await WidgetServer.loadForDisplay()
  }

  static func flushQueue() async {
    let task: Task<Void, Never> = lock.withLock {
      let previous = flushChain
      let next = Task {
        if let previous { await previous.value }
        await flushQueueOnce()
      }
      flushChain = next
      return next
    }
    await task.value
  }

  private static func flushQueueOnce() async {
    let queue = loadQueue()
    for action in queue {
      let status = await sendAction(action)
      if status == 200 { continue }
      if status == 409 && action.kind == "timerStart" { continue }
      break
    }
  }

}
