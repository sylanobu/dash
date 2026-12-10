import Foundation
import WidgetKit

// データ方式（2026-12-10 本人決定で App Group 主経路へ復帰）:
// ウィジェットは App Group 共有コンテナのスナップショットを主経路とし、
// Worker の /api/widget/snapshot はフォールバック（App Group が無い・
// 古い日付のときだけ使う）。タイマー等のリアルタイム反映は
// App Group 書き込み＋タイムライン即時リロードで担保する。
//
// - 認証: Info.plist の DashWidgetToken（埋め込み）＋端末 ID
//   （X-Widget-Device。自コンテナに永続化）。サーバー側で
//   ペアリング登録済みの端末だけが取得・操作できる。
// - 取得結果は自コンテナ（UserDefaults.standard）にキャッシュし、
//   オフライン時はキャッシュを表示する。
// - アプリ側 native-app-intents/WidgetServer.swift と同一実装。
enum WidgetServer {
  private static let cacheKey = "dashWidgetServerCache"
  private static let fetchedAtKey = "dashWidgetServerFetchedAt"
  private static let deviceIDKey = "dashWidgetDeviceID"
  private static let badgeKey = "dashWidgetBadgeEnabled"
  private static let bannerKey = "dashWidgetTimerStartNotify"
  private static let diagKey = "dashWidgetFetchDiag"

  struct FetchDiag: Codable {
    var lastFetchAtEpochMs: Double = 0
    var lastStatus: Int = 0
    var lastError: String = ""
    var source: String = "" // "server" | "cache" | "group" | "none"
  }

  // MARK: - 設定（Info.plist）

  private static func plistValue(_ key: String) -> String? {
    if let v = Bundle.main.infoDictionary?[key] as? String, !v.isEmpty {
      return v
    }
    // 拡張側で自 plist に無い場合はホストアプリの plist を読む
    let hostURL = Bundle.main.bundleURL
      .deletingLastPathComponent()
      .deletingLastPathComponent()
    if hostURL.pathExtension == "app",
       let dict = NSDictionary(contentsOf: hostURL.appendingPathComponent("Info.plist")) as? [String: Any],
       let v = dict[key] as? String, !v.isEmpty {
      return v
    }
    return nil
  }

  static var apiBase: String {
    plistValue("DashWidgetApiBase") ?? "https://muse-dash.shirakatahidenobu.workers.dev"
  }

  static var token: String? {
    plistValue("DashWidgetToken")
  }

  static var isConfigured: Bool {
    token != nil
  }

  static func deviceID() -> String {
    let defaults = UserDefaults.standard
    if let existing = defaults.string(forKey: deviceIDKey), !existing.isEmpty {
      return existing
    }
    let id = UUID().uuidString
    defaults.set(id, forKey: deviceIDKey)
    return id
  }

  // MARK: - キャッシュ

  static func cachedSnapshot() -> DashSnapshot? {
    guard let json = UserDefaults.standard.string(forKey: cacheKey),
          let data = json.data(using: .utf8) else {
      return nil
    }
    return (try? JSONDecoder().decode(DashSnapshot.self, from: data))?.sortedForDisplay()
  }

  static func saveCache(_ snap: DashSnapshot) {
    var copy = snap
    copy.version = 3
    guard let data = try? JSONEncoder().encode(copy),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    UserDefaults.standard.set(json, forKey: cacheKey)
  }

  /// アプリが App Group へ書く認証・設定（dashWidgetAuth）。主経路の設定源。
  private static func groupAuth() -> [String: Any]? {
    for id in AppGroupResolver.candidateIDs() {
      if let json = UserDefaults(suiteName: id)?.string(forKey: "dashWidgetAuth"),
         let data = json.data(using: .utf8),
         let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
        return obj
      }
    }
    return nil
  }

  static var badgeEnabled: Bool {
    if let badge = groupAuth()?["badge"] as? Bool { return badge }
    return UserDefaults.standard.object(forKey: badgeKey) as? Bool ?? true
  }

  static var timerStartNotifyEnabled: Bool {
    if let banner = groupAuth()?["timerStartNotify"] as? Bool { return banner }
    return UserDefaults.standard.object(forKey: bannerKey) as? Bool ?? true
  }

  static func fetchDiag() -> FetchDiag {
    guard let json = UserDefaults.standard.string(forKey: diagKey),
          let data = json.data(using: .utf8),
          let diag = try? JSONDecoder().decode(FetchDiag.self, from: data) else {
      return FetchDiag()
    }
    return diag
  }

  private static func saveDiag(_ diag: FetchDiag) {
    guard let data = try? JSONEncoder().encode(diag),
          let json = String(data: data, encoding: .utf8) else {
      return
    }
    UserDefaults.standard.set(json, forKey: diagKey)
  }

  // MARK: - 取得

  /// サーバーからスナップショットを取得してキャッシュを更新する。
  /// 失敗時は nil（呼び出し側はキャッシュ→App Group の順に落とす）。
  @discardableResult
  static func refresh() async -> DashSnapshot? {
    guard let token, let url = URL(string: apiBase + "/api/widget/snapshot") else {
      var diag = fetchDiag()
      diag.lastError = "not_configured"
      saveDiag(diag)
      return nil
    }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.timeoutInterval = 4
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(deviceID(), forHTTPHeaderField: "X-Widget-Device")
    var diag = fetchDiag()
    diag.lastFetchAtEpochMs = Date().timeIntervalSince1970 * 1000
    do {
      let (data, response) = try await URLSession.shared.data(for: request)
      let status = (response as? HTTPURLResponse)?.statusCode ?? 0
      diag.lastStatus = status
      guard status == 200 else {
        let err = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["error"] as? String
        diag.lastError = err ?? "http_\(status)"
        saveDiag(diag)
        return nil
      }
      // 設定の副次キー（バッジ・開始バナー）を拾う。スナップショット本体の
      // デコードは余分なキーを無視する。
      if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
        if let badge = obj["widgetBadgeEnabled"] as? Bool {
          UserDefaults.standard.set(badge, forKey: badgeKey)
        }
        if let banner = obj["widgetTimerStartNotify"] as? Bool {
          UserDefaults.standard.set(banner, forKey: bannerKey)
        }
      }
      guard let snap = try? JSONDecoder().decode(DashSnapshot.self, from: data) else {
        diag.lastError = "decode_error"
        saveDiag(diag)
        return nil
      }
      UserDefaults.standard.set(String(data: data, encoding: .utf8), forKey: cacheKey)
      UserDefaults.standard.set(diag.lastFetchAtEpochMs, forKey: fetchedAtKey)
      diag.lastError = ""
      diag.source = "server"
      saveDiag(diag)
      return snap
    } catch {
      diag.lastStatus = 0
      diag.lastError = "network"
      saveDiag(diag)
      return nil
    }
  }

  /// 表示用スナップショット: App Group 主経路。
  /// - App Group に今日のスナップショットがあり新しければ即返す
  ///   （サーバー往復なし＝リアルタイム）。
  /// - 今日のものだが 30 分以上古く、保留アクションが無いときだけ
  ///   サーバー真値で寄せて App Group へ書き戻す（アプリ未起動時の保険）。
  /// - App Group が無い・古い日付のときはサーバー → キャッシュ → App Group。
  static func loadForDisplay() async -> DashSnapshot? {
    let group = DashSnapshot.loadFromGroup()
    if let group, !group.isStale(on: Date()) {
      let ageMs = Date().timeIntervalSince1970 * 1000 - group.updatedAtEpochMs
      if ageMs < 1_800_000 || WidgetActionStore.hasPendingActions() {
        var diag = fetchDiag()
        diag.source = "group"
        saveDiag(diag)
        return group.normalizingLegacyPaused().sortedForDisplay()
      }
      if let server = await refresh(), server.date == group.date {
        server.save()
        return server.normalizingLegacyPaused().sortedForDisplay()
      }
      return group.normalizingLegacyPaused().sortedForDisplay()
    }
    if let server = await refresh() {
      server.save()
      return server.normalizingLegacyPaused().sortedForDisplay()
    }
    if let cached = cachedSnapshot() {
      return cached.normalizingLegacyPaused().sortedForDisplay()
    }
    return group?.normalizingLegacyPaused().sortedForDisplay()
  }

  // MARK: - 操作送信

  /// ウィジェット操作をサーバーへ送る。戻り値は (HTTP ステータス, JSON)。
  static func postAction(_ body: [String: Any]) async -> (Int, [String: Any]?) {
    guard let token, let url = URL(string: apiBase + "/api/widget/action"),
          let data = try? JSONSerialization.data(withJSONObject: body) else {
      return (0, nil)
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = 6
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    request.setValue(deviceID(), forHTTPHeaderField: "X-Widget-Device")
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
