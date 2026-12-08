import BackgroundTasks
import ExpoModulesCore
import Foundation
import UIKit
import UserNotifications
import WidgetKit

// Phase 46: BG 定期チェック（プッシュ代替）。
//
// サーバープッシュは無料 Personal Team では署名できないため、
// BGAppRefreshTask / BGProcessingTask で /api/updates を定期取得し、
// 前回ダイジェストとの差分（銀ペンからのお知らせ・今日のタスク追加・
// 明日期限・予定変更）をローカル通知にする。JS は起動しない。
//
// - 実行時刻は iOS が決める（earliestBeginDate は下限のヒント）。
//   数十分〜数時間遅れることがある。低電力モードや「App の
//   バックグラウンド更新」オフでは実行されない。アプリを強制終了
//   すると次に開くまで実行されない。
// - 差分検知の規則は src/lib/bgDiffPlan.ts と同一（単体テスト対象）。
// - ダイジェストからウィジェットスナップショットも書き直す
//   （タイマー状態は既存スナップショットのものをそのまま保持）。

public class DashBackgroundAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  @MainActor
  public func subscriberDidRegister() {
    DashBackgroundCheck.registerTasks()
    DashBackgroundCheck.submitRequests()
  }

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    DashBackgroundCheck.registerTasks()
    DashBackgroundCheck.submitRequests()
    return true
  }
}

enum DashBackgroundCheck {
  static let refreshIdentifier = "work.shirakatahidenobu.musedash.refresh"
  static let processingIdentifier = "work.shirakatahidenobu.musedash.processing"

  private static let authKey = "dashWidgetAuth"
  private static let snapshotKey = "dashWidgetSnapshot"
  private static let digestKey = "dashLastDigest"
  private static let lastCheckedKey = "dashLastCheckedAt"
  private static let historyKey = "dashNotifyHistory"
  private static let enabledKey = "dashBgCheckEnabled"
  private static let intervalKey = "dashBgIntervalMinutes"
  private static let historyCap = 20

  private static var registered = false

  // MARK: - 登録とスケジュール

  static func registerTasks() {
    guard !registered else { return }
    registered = true
    BGTaskScheduler.shared.register(
      forTaskWithIdentifier: refreshIdentifier,
      using: nil
    ) { task in
      handle(task: task)
    }
    BGTaskScheduler.shared.register(
      forTaskWithIdentifier: processingIdentifier,
      using: nil
    ) { task in
      handle(task: task)
    }
  }

  static func setSettings(enabled: Bool, intervalMinutes: Int) {
    for id in AppGroupResolver.candidateIDs() {
      let defaults = UserDefaults(suiteName: id)
      defaults?.set(enabled, forKey: enabledKey)
      defaults?.set(intervalMinutes, forKey: intervalKey)
    }
    if enabled {
      submitRequests()
    } else {
      cancelRequests()
    }
  }

  static func submitRequests() {
    guard isEnabled() else { return }
    let scheduler = BGTaskScheduler.shared
    scheduler.cancel(taskRequestWithIdentifier: refreshIdentifier)
    let refresh = BGAppRefreshTaskRequest(identifier: refreshIdentifier)
    refresh.earliestBeginDate = Date().addingTimeInterval(
      TimeInterval(intervalMinutes() * 60)
    )
    try? scheduler.submit(refresh)

    scheduler.cancel(taskRequestWithIdentifier: processingIdentifier)
    let processing = BGProcessingTaskRequest(identifier: processingIdentifier)
    processing.earliestBeginDate = nextTwoAmJst()
    processing.requiresNetworkConnectivity = true
    processing.requiresExternalPower = false
    try? scheduler.submit(processing)
  }

  static func cancelRequests() {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: refreshIdentifier)
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: processingIdentifier)
  }

  private static func handle(task: BGTask) {
    // 次回分を先に張る（この実行が失敗しても次が来る）
    submitRequests()
    let box = CompletionBox()
    let work = Task {
      let result = await runCheck()
      box.complete(task: task, success: result.ok)
    }
    task.expirationHandler = {
      work.cancel()
      box.complete(task: task, success: false)
    }
  }

  private final class CompletionBox {
    private let lock = NSLock()
    private var done = false
    func complete(task: BGTask, success: Bool) {
      lock.lock()
      let should = !done
      done = true
      lock.unlock()
      if should {
        task.setTaskCompleted(success: success)
      }
    }
  }

  // MARK: - 設定・状態

  static func isEnabled() -> Bool {
    for id in AppGroupResolver.candidateIDs() {
      if let value = UserDefaults(suiteName: id)?.object(forKey: enabledKey) as? Bool {
        return value
      }
    }
    return true
  }

  static func intervalMinutes() -> Int {
    for id in AppGroupResolver.candidateIDs() {
      let value = UserDefaults(suiteName: id)?.integer(forKey: intervalKey) ?? 0
      if [15, 30, 60, 180].contains(value) { return value }
    }
    return 30
  }

  static func lastCheckedAtMs() -> Double {
    for id in AppGroupResolver.candidateIDs() {
      let value = UserDefaults(suiteName: id)?.double(forKey: lastCheckedKey) ?? 0
      if value > 0 { return value }
    }
    return 0
  }

  static func historyJson() -> String {
    for id in AppGroupResolver.candidateIDs() {
      if let json = UserDefaults(suiteName: id)?.string(forKey: historyKey) {
        return json
      }
    }
    return "[]"
  }

  static func refreshStatus() -> String {
    let status: UIBackgroundRefreshStatus
    if Thread.isMainThread {
      status = UIApplication.shared.backgroundRefreshStatus
    } else {
      status = DispatchQueue.main.sync {
        UIApplication.shared.backgroundRefreshStatus
      }
    }
    switch status {
    case .available: return "available"
    case .denied: return "denied"
    case .restricted: return "restricted"
    @unknown default: return "restricted"
    }
  }

  private static func nextTwoAmJst() -> Date {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let now = Date()
    var comps = cal.dateComponents([.year, .month, .day], from: now)
    comps.hour = 2
    comps.minute = 0
    comps.second = 0
    let today2am = cal.date(from: comps) ?? now
    return today2am > now ? today2am : cal.date(byAdding: .day, value: 1, to: today2am) ?? now
  }

  // MARK: - チェック実行

  struct CheckResult {
    var ok: Bool
    var notified: Int
  }

  static func runCheckNowJson() async -> String {
    let result = await runCheck()
    let payload: [String: Any] = [
      "ok": result.ok,
      "notified": result.notified,
      "lastCheckedAt": lastCheckedAtMs(),
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
          let json = String(data: data, encoding: .utf8) else {
      return "{\"ok\":false,\"notified\":0}"
    }
    return json
  }

  static func runCheck() async -> CheckResult {
    guard let auth = loadAuth() else {
      // 未ログイン: 静かに成功で終える
      return CheckResult(ok: true, notified: 0)
    }
    guard let url = URL(string: auth.apiBase + "/api/updates") else {
      return CheckResult(ok: false, notified: 0)
    }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.timeoutInterval = 20
    request.setValue("Bearer \(auth.token)", forHTTPHeaderField: "Authorization")
    let data: Data
    do {
      let (responseData, response) = try await URLSession.shared.data(for: request)
      guard (response as? HTTPURLResponse)?.statusCode == 200 else {
        return CheckResult(ok: false, notified: 0)
      }
      data = responseData
    } catch {
      // ネットワーク失敗: 旧ダイジェストを保ち、次回実行で再試行する
      return CheckResult(ok: false, notified: 0)
    }
    if Task.isCancelled { return CheckResult(ok: false, notified: 0) }
    guard let digest = try? JSONDecoder().decode(BgDigest.self, from: data) else {
      return CheckResult(ok: false, notified: 0)
    }
    let nowMs = Date().timeIntervalSince1970 * 1000
    let last = loadLastDigest()
    let notifications = diffNotifications(last: last, digest: digest, nowMs: nowMs)
    var posted: [BgNotification] = []
    for (index, n) in notifications.enumerated() {
      let ok = await DashNotifier.post(
        title: n.title,
        body: n.body,
        identifier: "dash-bg-\(Int(nowMs))-\(index)",
        threadIdentifier: "dash-updates"
      )
      if ok { posted.append(n) }
    }
    storeDigest(data: data, nowMs: nowMs)
    appendHistory(posted, nowMs: nowMs)
    rewriteSnapshot(digest: digest, auth: auth, nowMs: nowMs)
    WidgetCenter.shared.reloadAllTimelines()
    if #available(iOS 18.0, *) {
      ControlCenter.shared.reloadAllControls()
    }
    return CheckResult(ok: true, notified: posted.count)
  }

  // MARK: - ダイジェストと差分検知（bgDiffPlan.ts と同一規則）

  struct BgNotice: Codable {
    var id: String
    var title: String
    var body: String
    var createdAt: String?
  }

  struct BgTask: Codable {
    var id: String
    var title: String
    var done: Bool
    var due: String?
    var date: String?
    var est: Double?
    var materialId: String?
    var material: String?
    var subject: String?
  }

  struct BgEvent: Codable {
    var id: String
    var title: String
    var start: String
    var end: String
    var allDay: Bool
    var calendarName: String
    var location: String?
  }

  struct BgDigest: Codable {
    var date: String
    var notices: [BgNotice]
    var todayTasks: [BgTask]
    var todayEvents: [BgEvent]
  }

  struct BgNotification {
    var kind: String
    var title: String
    var body: String
    var dedupeKey: String
  }

  static func diffNotifications(
    last: BgDigest?,
    digest: BgDigest,
    nowMs: Double
  ) -> [BgNotification] {
    guard let last else { return [] }
    var out: [BgNotification] = []
    let seenNotices = Set(last.notices.map(\.id))
    for n in digest.notices where !seenNotices.contains(n.id) {
      out.append(BgNotification(
        kind: "notice", title: n.title, body: n.body, dedupeKey: "notice:\(n.id)"
      ))
    }
    // 日付が替わったらタスク・予定は基準化する（お知らせのみ通知）
    if last.date != digest.date { return out }

    let tomorrow = addDaysYmd(digest.date, 1)
    let lastTasks = Dictionary(last.todayTasks.map { ($0.id, $0) }) { a, _ in a }
    var dueTomorrow: [BgTask] = []
    var added: [BgTask] = []
    for t in digest.todayTasks where !t.done {
      let prev = lastTasks[t.id]
      let isDueTomorrow = t.due == tomorrow && (prev == nil || prev?.due != tomorrow)
      if isDueTomorrow {
        dueTomorrow.append(t)
      } else if prev == nil {
        added.append(t)
      }
    }
    if dueTomorrow.count > 2 {
      out.append(BgNotification(
        kind: "dueTomorrow",
        title: "明日期限の課題があります",
        body: groupedBody(dueTomorrow.map(\.title)),
        dedupeKey: "dueTomorrow:\(digest.date):group"
      ))
    } else {
      for t in dueTomorrow {
        out.append(BgNotification(
          kind: "dueTomorrow",
          title: "明日期限の課題があります",
          body: t.title,
          dedupeKey: "dueTomorrow:\(t.id)"
        ))
      }
    }
    if added.count > 2 {
      out.append(BgNotification(
        kind: "taskAdded",
        title: "今日のタスクが追加されました",
        body: groupedBody(added.map(\.title)),
        dedupeKey: "taskAdded:\(digest.date):group"
      ))
    } else {
      for t in added {
        out.append(BgNotification(
          kind: "taskAdded",
          title: "今日のタスクが追加されました",
          body: t.title,
          dedupeKey: "taskAdded:\(t.id)"
        ))
      }
    }

    let lastEvents = Dictionary(last.todayEvents.map { ($0.id, $0) }) { a, _ in a }
    var changed: [BgEvent] = []
    for ev in digest.todayEvents {
      if !ev.allDay, let end = parseISODate(ev.end), end.timeIntervalSince1970 * 1000 <= nowMs {
        continue
      }
      let prev = lastEvents[ev.id]
      if prev == nil || prev?.start != ev.start {
        changed.append(ev)
      }
    }
    func eventBody(_ ev: BgEvent) -> String {
      ev.allDay ? "\(ev.title)（終日）" : "\(ev.title) \(hhmm(ev.start))"
    }
    if changed.count > 2 {
      out.append(BgNotification(
        kind: "eventChanged",
        title: "予定が追加/変更されました",
        body: groupedBody(changed.map(eventBody)),
        dedupeKey: "eventChanged:\(digest.date):group"
      ))
    } else {
      for ev in changed {
        out.append(BgNotification(
          kind: "eventChanged",
          title: "予定が追加/変更されました",
          body: eventBody(ev),
          dedupeKey: "eventChanged:\(ev.id)"
        ))
      }
    }
    return out
  }

  private static func groupedBody(_ titles: [String]) -> String {
    let shown = titles.prefix(3).joined(separator: "、")
    return titles.count > 3 ? "\(shown)、ほか\(titles.count - 3)件" : shown
  }

  private static func addDaysYmd(_ ymd: String, _ days: Int) -> String {
    let parts = ymd.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return ymd }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(secondsFromGMT: 0)!
    guard let date = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])),
          let shifted = cal.date(byAdding: .day, value: days, to: date) else {
      return ymd
    }
    let c = cal.dateComponents([.year, .month, .day], from: shifted)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
  }

  private static func hhmm(_ iso: String) -> String {
    iso.count >= 16 ? String(iso.dropFirst(11).prefix(5)) : ""
  }

  private static func parseISODate(_ iso: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    if let date = formatter.date(from: iso) { return date }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let parts = iso.prefix(10).split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return nil }
    return cal.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
  }

  // MARK: - 保存とスナップショット再描画

  private struct BgAuth: Codable {
    var token: String
    var apiBase: String
    var badge: Bool?
  }

  private static func loadAuth() -> BgAuth? {
    for id in AppGroupResolver.candidateIDs() {
      guard let json = UserDefaults(suiteName: id)?.string(forKey: authKey),
            let data = json.data(using: .utf8),
            let auth = try? JSONDecoder().decode(BgAuth.self, from: data) else {
        continue
      }
      return auth
    }
    return nil
  }

  private static func loadLastDigest() -> BgDigest? {
    for id in AppGroupResolver.candidateIDs() {
      guard let json = UserDefaults(suiteName: id)?.string(forKey: digestKey),
            let data = json.data(using: .utf8),
            let digest = try? JSONDecoder().decode(BgDigest.self, from: data) else {
        continue
      }
      return digest
    }
    return nil
  }

  private static func storeDigest(data: Data, nowMs: Double) {
    guard let json = String(data: data, encoding: .utf8) else { return }
    for id in AppGroupResolver.candidateIDs() {
      let defaults = UserDefaults(suiteName: id)
      defaults?.set(json, forKey: digestKey)
      defaults?.set(nowMs, forKey: lastCheckedKey)
    }
  }

  private struct HistoryEntry: Codable {
    var at: Double
    var title: String
    var body: String
  }

  private static func appendHistory(_ posted: [BgNotification], nowMs: Double) {
    guard !posted.isEmpty else { return }
    var entries: [HistoryEntry] = []
    if let data = historyJson().data(using: .utf8),
       let decoded = try? JSONDecoder().decode([HistoryEntry].self, from: data) {
      entries = decoded
    }
    let fresh = posted.map { HistoryEntry(at: nowMs, title: $0.title, body: $0.body) }
    entries = Array((fresh + entries).prefix(historyCap))
    guard let data = try? JSONEncoder().encode(entries),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(json, forKey: historyKey)
    }
  }

  /// ダイジェストからウィジェットスナップショットを書き直す（タイマーは保持）
  private static func rewriteSnapshot(digest: BgDigest, auth: BgAuth, nowMs: Double) {
    var timer: Any = ["state": "idle"]
    var examName: Any = "共テ体験受験"
    var examDateISO: Any = "2027-01-17"
    for id in AppGroupResolver.candidateIDs() {
      guard let json = UserDefaults(suiteName: id)?.string(forKey: snapshotKey),
            let data = json.data(using: .utf8),
            let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let existing = dict["timer"] else {
        continue
      }
      timer = existing
      if let name = dict["examName"] { examName = name }
      if let date = dict["examDateISO"] { examDateISO = date }
      break
    }
    let snapshotTasks = digest.todayTasks.filter { task in
      guard let date = task.date else { return false }
      return date <= digest.date
    }
    var remainingCount = 0
    var remainingMinutes = 0
    var totalMinutes = 0
    var doneMinutes = 0
    var taskDicts: [[String: Any]] = []
    for t in snapshotTasks {
      let est = Int((t.est ?? 0).rounded())
      totalMinutes += est
      if t.done {
        doneMinutes += est
      } else {
        remainingCount += 1
        remainingMinutes += est
      }
      var dict: [String: Any] = [
        "id": t.id,
        "title": t.title,
        "est": est,
        "done": t.done,
      ]
      if let materialId = t.materialId { dict["materialId"] = materialId }
      if let material = t.material { dict["material"] = material }
      if let subject = t.subject { dict["subject"] = subject }
      taskDicts.append(dict)
    }
    let eventDicts: [[String: Any]] = digest.todayEvents.map { ev in
      var dict: [String: Any] = [
        "id": ev.id,
        "title": ev.title,
        "startISO": ev.start,
        "endISO": ev.end,
        "allDay": ev.allDay,
        "calendarName": ev.calendarName,
      ]
      if let location = ev.location, !location.isEmpty {
        dict["location"] = location
      }
      return dict
    }
    let snapshot: [String: Any] = [
      "version": 2,
      "date": digest.date,
      "updatedAtEpochMs": nowMs,
      "tasks": taskDicts,
      "remainingCount": remainingCount,
      "remainingMinutes": remainingMinutes,
      "totalMinutes": totalMinutes,
      "doneMinutes": doneMinutes,
      "timer": timer,
      "events": eventDicts,
      "examName": examName,
      "examDateISO": examDateISO,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: snapshot),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(json, forKey: snapshotKey)
    }
    if auth.badge != false {
      let center = UNUserNotificationCenter.current()
      center.getNotificationSettings { settings in
        guard settings.badgeSetting == .enabled else { return }
        center.setBadgeCount(remainingCount) { _ in }
      }
    }
  }
}
