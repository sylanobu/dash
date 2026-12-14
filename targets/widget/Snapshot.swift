import Foundation

// アプリが App Group UserDefaults へ書くスナップショット（Phase 45 + 46 + 48）。
// RN 側 src/lib/widgetSnapshot.ts の WidgetSnapshot と形を一致させること。
// Phase 48 の v3 追加フィールド（実績分・期限超過・明日以降の予定など）は
// 任意項目として読むため、v2 スナップショットもそのまま読める。
// アプリ側 native-app-intents/SnapshotModels.swift と同一実装。
struct DashSnapshot: Codable {
  struct Task: Codable {
    var id: String?
    var title: String
    // 目安時間は小数で来ても壊れないよう Double で受けて丸める（表示には使わない）
    var estValue: Double
    var done: Bool
    var materialId: String?
    var material: String?
    var subject: String?
    /// Phase 48: 実施日が今日より前で未完了（期限超過。題名を朱にする）
    var overdue: Bool?
    /// Phase 48: このタスクの今日の実績分
    var elapsedMinutesValue: Double?

    var est: Int { Int(estValue.rounded()) }
    var isOverdue: Bool { overdue == true }
    var elapsedMinutes: Int { Int((elapsedMinutesValue ?? 0).rounded()) }

    /// 教材名（無ければ空）
    var materialText: String {
      guard let material, !material.isEmpty, !title.hasPrefix(material) else { return "" }
      return material
    }

    enum CodingKeys: String, CodingKey {
      case id
      case title
      case estValue = "est"
      case done
      case materialId
      case material
      case subject
      case overdue
      case elapsedMinutesValue = "elapsedMinutes"
    }
  }

  /// Phase 48: 直近に完了したタスク
  struct RecentCompleted: Codable {
    var id: String
    var title: String
    var material: String
    var elapsedMinutesValue: Double

    var elapsedMinutes: Int { Int(elapsedMinutesValue.rounded()) }
    var materialText: String {
      guard !material.isEmpty, !title.hasPrefix(material) else { return "" }
      return material
    }

    enum CodingKeys: String, CodingKey {
      case id
      case title
      case material
      case elapsedMinutesValue = "elapsedMinutes"
    }
  }

  /// Phase 48: 教材別の今日の実績
  struct MaterialActual: Codable {
    var material: String
    var minutesValue: Double

    var minutes: Int { Int(minutesValue.rounded()) }

    enum CodingKeys: String, CodingKey {
      case material
      case minutesValue = "minutes"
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
    /// 一時停止廃止前の paused 状態から変換された計測中か（終了時に区間を閉じ直さない）
    var legacyPaused: Bool?

    var isActive: Bool { state == "running" }
    /// 一時停止は廃止済み。過去の paused は読み込み時に計測中へ変換される
    var isPaused: Bool { false }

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

    /// 表示時刻での経過秒
    func elapsedSeconds(at date: Date) -> Double {
      switch state {
      case "running", "paused":
        return accumulatedMsValue / 1000
          + max(0, date.timeIntervalSince1970 - segmentStartMs / 1000)
      default:
        return 0
      }
    }

    /// 現在区間だけの経過秒（実績への加算用。一時停止中は 0）
    func liveSegmentSeconds(at date: Date) -> Double {
      guard state == "running" else { return 0 }
      return max(0, date.timeIntervalSince1970 - segmentStartMs / 1000)
    }

    var displayName: String {
      if let materialName, !materialName.isEmpty { return materialName }
      if let material, !material.isEmpty { return material }
      if let name, !name.isEmpty { return name }
      return "学習"
    }

    /// 題名の教材側（無ければ空）。タスク自体が教材のとき教材名＝
    /// タスク名になるため、内容側と重なる場合は空にする
    var materialText: String {
      if let material, !material.isEmpty, !(name ?? "").hasPrefix(material) {
        return material
      }
      return ""
    }

    /// 題名の内容側
    var contentText: String {
      if let name, !name.isEmpty { return name }
      return displayName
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

    func isOngoing(at date: Date) -> Bool {
      guard let start = startDate, let end = endDate else { return false }
      return start <= date && date < end
    }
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
  /// Phase 48: 完了件数
  var doneCount: Int? = nil
  /// Phase 48: 今日の実績分（終了済み記録の合計。計測中区間は含まない）
  var actualMinutesTodayValue: Double? = nil
  /// Phase 48: 実績が読めたか（false の間は実績を表示しない）
  var hasActualMinutes: Bool? = nil
  /// Phase 48: 直近の完了タスク（新しい順）
  var recentCompleted: [RecentCompleted]? = nil
  /// Phase 48: 教材別実績（多い順）
  var materialActuals: [MaterialActual]? = nil
  var timer: Timer
  /// Phase 46: 今日の予定（生活ブロック除く）。旧スナップショットでは欠ける
  var events: [Event]?
  /// Phase 48: 明日・明後日の予定
  var tomorrowEvents: [Event]? = nil
  var dayAfterEvents: [Event]? = nil
  /// Phase 46: 試験カウントダウン（旧スナップショットでは欠ける）
  var examName: String? = nil
  var examDateISO: String? = nil

  var todaysEvents: [Event] { events ?? [] }
  var tomorrowsEvents: [Event] { tomorrowEvents ?? [] }
  var dayAftersEvents: [Event] { dayAfterEvents ?? [] }

  var doneCountValue: Int { doneCount ?? tasks.filter { $0.done }.count }
  var recentCompletedList: [RecentCompleted] { recentCompleted ?? [] }
  var materialActualList: [MaterialActual] { materialActuals ?? [] }

  /// 表示時刻での実績分。読めていない場合は nil（件数のみ表示する）
  func actualMinutes(at date: Date) -> Int? {
    guard hasActualMinutes == true, let base = actualMinutesTodayValue else { return nil }
    let live = timer.liveSegmentSeconds(at: date) / 60
    return Int((base + live).rounded())
  }

  /// 実績の HH:MM 表記（読めていなければ nil）
  func actualText(at date: Date) -> String? {
    guard let minutes = actualMinutes(at: date) else { return nil }
    return String(format: "%02d:%02d", minutes / 60, minutes % 60)
  }

  /// 統計の標準形「残り6件・完了4件・実績01:35」
  func statsLine(at date: Date) -> String {
    var parts = ["残り\(remainingCount)件", "完了\(doneCountValue)件"]
    if let actual = actualText(at: date) {
      parts.append("実績\(actual)")
    }
    return parts.joined(separator: "・")
  }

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

  /// 試験日「1月17日（日）」
  var examDateText: String {
    guard let d = DashSnapshot.parseISODate(examDateValue) else { return examDateValue }
    return DashSnapshot.monthDayText(d)
  }

  /// 試験日「（1月17日）」（カウントダウン小用。曜日なし）
  var examDateTextShort: String {
    guard let d = DashSnapshot.parseISODate(examDateValue) else { return "（\(examDateValue)）" }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.month, .day], from: d)
    return "（\(c.month ?? 0)月\(c.day ?? 0)日）"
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
    if days == 0 { return "今日" }
    return "終了"
  }

  // MARK: - 予定の絞り込み（表示時刻基準。終わった予定は出さない）

  /// 終了していない予定（終日は先頭の並びを保つ）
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

  /// 今日の予定が全部終わったか（明日画面への切替判定）
  func todayScheduleFinished(at date: Date) -> Bool {
    remainingEvents(at: date).isEmpty
  }

  /// 明日の表示行（終日→開始順）
  var tomorrowRows: [Event] {
    tomorrowsEvents.sorted { a, b in
      if a.allDay != b.allDay { return a.allDay }
      return (a.startDate ?? .distantFuture) < (b.startDate ?? .distantFuture)
    }
  }

  /// 明後日の表示行
  var dayAfterRows: [Event] {
    dayAftersEvents.sorted { a, b in
      if a.allDay != b.allDay { return a.allDay }
      return (a.startDate ?? .distantFuture) < (b.startDate ?? .distantFuture)
    }
  }

  /// 明日の日付（表示日の翌日）
  func tomorrowDate(at date: Date) -> Date {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    return cal.date(byAdding: .day, value: 1, to: date) ?? date
  }

  // MARK: - 日付・時刻の整形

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

  /// 時刻は 0 埋め2桁（08:30）。列の右端を揃えるため全画面で共通
  static func hhmm(_ date: Date) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
  }

  /// 「1月17日（日）」
  static func monthDayText(_ date: Date) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.month, .day, .weekday], from: date)
    let weekdays = ["日", "月", "火", "水", "木", "金", "土"]
    let dow = weekdays[max(0, min(6, (c.weekday ?? 1) - 1))]
    return "\(c.month ?? 0)月\(c.day ?? 0)日（\(dow)）"
  }

  /// 「12/10」形式の日付（予定小の明日見出し用。2026-12-09 本人指示）
  static func slashDateText(_ date: Date) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.month, .day], from: date)
    return "\(c.month ?? 0)/\(c.day ?? 0)"
  }

  /// 「M/D(曜)」の短い日付（明日の見出し用）
  static func shortDateText(_ date: Date) -> String {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Tokyo")!
    let c = cal.dateComponents([.month, .day, .weekday], from: date)
    let weekdays = ["日", "月", "火", "水", "木", "金", "土"]
    let dow = weekdays[max(0, min(6, (c.weekday ?? 1) - 1))]
    return "\(c.month ?? 0)/\(c.day ?? 0)(\(dow))"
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
    case doneCount
    case actualMinutesTodayValue = "actualMinutesToday"
    case hasActualMinutes
    case recentCompleted
    case materialActuals
    case timer
    case events
    case tomorrowEvents
    case dayAfterEvents
    case examName
    case examDateISO
  }

  /// 残りタスク（名前順。tasks 自体が表示順に並んでいる）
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
    self.date != DashSnapshot.taskDayString(date)
  }

  /// 表示名「教材│内容」（教材名が先頭。並び順のキー）
  static func taskDisplayLabel(_ task: Task) -> String {
    if let material = task.material, !material.isEmpty, !task.title.hasPrefix(material) {
      return "\(material)│\(task.title)"
    }
    return task.title
  }

  /// 表示順（本人決定 2026-12-10）: 未完了を名前順で上に、完了済みは下。
  /// チェックした瞬間に下へ移動し、未完了に戻せば名前順の位置へ戻る。
  /// 並べ替えのクロージャ内で self へ触ると排他アクセス違反になるため、
  /// ラベルを先にローカルへ計算してから並べ替える。
  mutating func sortTasksForDisplay() {
    let labeled = tasks.map { (task: $0, label: Self.taskDisplayLabel($0)) }
    tasks = labeled.sorted { a, b in
      if a.task.done != b.task.done { return !a.task.done }
      return a.label.localizedStandardCompare(b.label) == .orderedAscending
    }.map { $0.task }
  }

  func sortedForDisplay() -> DashSnapshot {
    var copy = self
    copy.sortTasksForDisplay()
    return copy
  }

  /// タスクの done 変更後に件数・目安分を数え直す（Phase 46 の楽観更新用）
  mutating func recomputeCounts() {
    remainingCount = tasks.filter { !$0.done }.count
    doneCount = tasks.filter { $0.done }.count
    remainingMinutesValue = Double(tasks.filter { !$0.done }.reduce(0) { $0 + $1.est })
    totalMinutesValue = Double(tasks.reduce(0) { $0 + $1.est })
    doneMinutesValue = Double(tasks.filter { $0.done }.reduce(0) { $0 + $1.est })
  }

  /// 学習日（午前3時切り替え。深夜0〜3時は前日）。タスク表示の「今日」判定用。
  /// 試験カウントダウンと締切日指定は暦日（jstDateString）のまま。
  static func taskDayString(_ date: Date) -> String {
    jstDateString(date.addingTimeInterval(-3 * 3600))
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

  /// デコード失敗時の最小限フォールバック（カウントダウンだけでも出す）
  private struct LenientSnapshot: Codable {
    var date: String?
    var updatedAtEpochMs: Double?
    var remainingCount: Int?
    var timer: Timer?
    var examName: String?
    var examDateISO: String?
  }

  /// ウィジェット側の読込結果を App Group へ残す（アプリの設定診断で読む）。
  /// アプリ側でこの診断が読めれば、入れ物（App Group）は一致している。
  /// foundInID は実際にスナップショットが読めた suite、candidates は走査した候補全て。
  static func writeDiag(result: String, snapshotDate: String?, foundInID: String? = nil) {
    let diag: [String: Any] = [
      "resolvedID": AppGroupResolver.resolvedID(),
      "foundInID": foundInID ?? "",
      "candidates": AppGroupResolver.candidateIDs(),
      "loadResult": result,
      "snapshotDate": snapshotDate ?? "",
      "atEpochMs": Date().timeIntervalSince1970 * 1000,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: diag),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(json, forKey: "dashWidgetDiag")
    }
  }

  /// 同期読み取り: App Group 優先（主経路）。アプリの書き込みと
  /// ウィジェットの楽観更新がそのまま表示に効く。App Group に
  /// 無いときだけサーバーキャッシュへ落とす。
  static func load() -> DashSnapshot? {
    if let snap = loadFromGroup() {
      return snap.normalizingLegacyPaused().sortedForDisplay()
    }
    return WidgetServer.cachedSnapshot()?.normalizingLegacyPaused().sortedForDisplay()
  }

  /// 一時停止廃止に伴う移行: paused のまま残ったタイマーは、累計を保って
  /// 一時停止時刻から計測中として扱う（サーバー側でも新しい区間で再開する）
  func normalizingLegacyPaused() -> DashSnapshot {
    guard timer.state == "paused" else { return self }
    var snap = self
    snap.timer.state = "running"
    snap.timer.segmentStartedAtEpochMs = snap.timer.pausedAtEpochMs ?? snap.timer.segmentStartMs
    snap.timer.startEpochMs = snap.timer.segmentStartedAtEpochMs
    snap.timer.legacyPaused = true
    return snap
  }

  static func loadFromGroup() -> DashSnapshot? {
    var sawValue = false
    var best: (snap: DashSnapshot, suiteID: String)?
    var lenientBest: (snap: DashSnapshot, suiteID: String)?
    for id in AppGroupResolver.candidateIDs() {
      guard let defaults = UserDefaults(suiteName: id),
            let json = defaults.string(forKey: "dashWidgetSnapshot"),
            let data = json.data(using: .utf8) else {
        continue
      }
      sawValue = true
      if let snap = try? JSONDecoder().decode(DashSnapshot.self, from: data) {
        // 複数 suite に値がある場合は一番新しいものを採る（古い suite の残骸に引きずられない）
        if best == nil || snap.updatedAtEpochMs > best!.snap.updatedAtEpochMs {
          best = (snap, id)
        }
        continue
      }
      // 全体デコードに失敗しても、日付とカウントダウンが読めれば最小表示する
      if let lenient = try? JSONDecoder().decode(LenientSnapshot.self, from: data),
         let date = lenient.date {
        let snap = DashSnapshot(
          version: 3,
          date: date,
          updatedAtEpochMs: lenient.updatedAtEpochMs ?? 0,
          tasks: [],
          remainingCount: lenient.remainingCount ?? 0,
          remainingMinutesValue: 0,
          totalMinutesValue: 0,
          doneMinutesValue: 0,
          timer: lenient.timer ?? Timer(state: "idle"),
          events: [],
          tomorrowEvents: [],
          dayAfterEvents: [],
          examName: lenient.examName,
          examDateISO: lenient.examDateISO
        )
        if lenientBest == nil || snap.updatedAtEpochMs > lenientBest!.snap.updatedAtEpochMs {
          lenientBest = (snap, id)
        }
      }
    }
    if let best {
      writeDiag(result: "ok", snapshotDate: best.snap.date, foundInID: best.suiteID)
      return best.snap
    }
    if let lenientBest {
      writeDiag(result: "lenient", snapshotDate: lenientBest.snap.date, foundInID: lenientBest.suiteID)
      return lenientBest.snap
    }
    writeDiag(result: sawValue ? "decodeError" : "missing", snapshotDate: nil)
    return nil
  }

  /// 楽観更新の保存: 全候補の App Group（主）とサーバーキャッシュ（フォールバック）へ書く
  func save() {
    var copy = sortedForDisplay()
    copy.version = 3
    WidgetServer.saveCache(copy)
    guard let data = try? JSONEncoder().encode(copy),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    for id in AppGroupResolver.candidateIDs() {
      UserDefaults(suiteName: id)?.set(json, forKey: "dashWidgetSnapshot")
    }
  }

  // MARK: - ギャラリー用サンプル（placeholder / プレビュー表示）

  static func sample(now: Date = Date()) -> DashSnapshot {
    func task(_ id: String, _ title: String, _ material: String, _ done: Bool, overdue: Bool = false, elapsed: Double = 0) -> Task {
      Task(
        id: id, title: title, estValue: 30, done: done,
        materialId: "m-\(id)", material: material, subject: nil,
        overdue: overdue, elapsedMinutesValue: elapsed
      )
    }
    func event(_ title: String, _ startMin: Double, _ endMin: Double, allDay: Bool = false) -> Event {
      let f = ISO8601DateFormatter()
      f.formatOptions = [.withInternetDateTime]
      f.timeZone = TimeZone(identifier: "Asia/Tokyo")
      return Event(
        id: "sample-\(title)", title: title,
        startISO: f.string(from: now.addingTimeInterval(startMin * 60)),
        endISO: f.string(from: now.addingTimeInterval(endMin * 60)),
        allDay: allDay, location: nil, calendarName: "学校"
      )
    }
    var snap = DashSnapshot(
      version: 3,
      date: taskDayString(now),
      updatedAtEpochMs: now.timeIntervalSince1970 * 1000,
      tasks: [
        task("s1", "場合の数 1-5", "青チャートIA", true, elapsed: 28),
        task("s2", "THEME 25", "解釈ポラリス1", false),
        task("s3", "文化の始まり", "河野塾 日本史通史", false),
        task("s4", "901-1050", "LEAP", false),
        task("s5", "1-10", "基礎英作文", false),
        task("s6", "II", "古文常識", false, overdue: true),
        task("s7", "⑮", "Aim High", false),
      ],
      remainingCount: 6,
      remainingMinutesValue: 0,
      totalMinutesValue: 0,
      doneMinutesValue: 0,
      doneCount: 4,
      actualMinutesTodayValue: 95,
      hasActualMinutes: true,
      recentCompleted: [
        RecentCompleted(id: "s1", title: "場合の数 1-5", material: "青チャートIA", elapsedMinutesValue: 28),
        RecentCompleted(id: "s0", title: "THEME 24", material: "解釈ポラリス1", elapsedMinutesValue: 22),
      ],
      materialActuals: [
        MaterialActual(material: "青チャートIA", minutesValue: 45),
        MaterialActual(material: "解釈ポラリス1", minutesValue: 30),
      ],
      timer: Timer(state: "idle"),
      events: [
        event("書道展", -60, 600, allDay: true),
        event("東進 飛翔 第1回", 60, 150),
        event("書道部", 240, 360),
      ],
      tomorrowEvents: [event("学校", 600, 900)],
      dayAfterEvents: [],
      examName: "共テ体験受験",
      examDateISO: "2027-01-17"
    )
    snap.recomputeCounts()
    snap.doneCount = 4
    return snap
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

/// 1時間以上は秒を落とす（LA ミニマル用）
func formatElapsedCompact(_ seconds: Double) -> String {
  let s = max(0, Int(seconds))
  if s >= 3600 {
    return String(format: "%d:%02d", s / 3600, (s % 3600) / 60)
  }
  return formatElapsed(seconds)
}

/// 分数を HH:MM に（実績表示）
func formatHHMM(_ minutes: Int) -> String {
  String(format: "%02d:%02d", minutes / 60, minutes % 60)
}
