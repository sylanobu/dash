import Foundation

// Phase 45: App Group ID の解決。
//
// コード上の ID は group.work.shirakatahidenobu.musedash だが、SideStore の
// 署名ではグループ ID が「元の ID + Team ID」に書き換えられ、書き換え後の
// ID が Info.plist の ALTAppGroups に書かれる（AltSign の仕組み）。
// 解決の優先順位は ALTAppGroups → 埋め込みプロビジョニングプロファイルの
// Entitlements → コード上の ID。プロファイル読み取りだけに頼ると、
// 拡張側でプロファイルが読めない／グループが載っていない場合に
// 本体とウィジェットで入れ物がずれてスナップショットが届かない。
//
// 2026-12-10 強化: 候補を全経路から集める。
// - 自バンドルとホストアプリ双方の ALTAppGroups（Bundle 経由＋Info.plist 直接読み）
// - 自バンドルとホスト双方の embedded.mobileprovision の Entitlements
//   （拡張が本体プロファイルで署名される場合は拡張側にプロファイルが無い）
// - Team ID から導く「コード上の ID + "." + Team ID」（AltSign の書き換え規則）
// 読み書きは候補全てを走査する前提で、この列挙が本体・拡張で一致することが重要。
// ウィジェット拡張側 targets/widget/AppGroupResolver.swift と同一実装。
enum AppGroupResolver {
  static let codedID = "group.work.shirakatahidenobu.musedash"

  static func resolvedID() -> String {
    candidateIDs().first ?? codedID
  }

  static func candidateIDs() -> [String] {
    var ids: [String] = []
    func add(_ id: String?) {
      guard let id, !id.isEmpty, !ids.contains(id) else { return }
      ids.append(id)
    }
    for id in altAppGroups() {
      add(id)
    }
    for id in entitledGroupIDs() {
      add(id)
    }
    if let team = teamID() {
      add("\(codedID).\(team)")
    }
    add(codedID)
    return ids
  }

  // MARK: - ホストアプリ

  /// 拡張からはホスト .app の URL を、本体からは自身を返す。
  private static func hostBundleURL() -> URL {
    let url = Bundle.main.bundleURL
    if url.pathExtension == "appex" {
      let host = url.deletingLastPathComponent().deletingLastPathComponent()
      if host.pathExtension == "app" {
        return host
      }
    }
    return url
  }

  // MARK: - ALTAppGroups

  /// SideStore / AltStore が再署名時に Info.plist へ書く書き換え後のグループ ID 一覧。
  /// 拡張の Info.plist に書かれない場合に備え、ホストアプリの Info.plist も見る。
  /// Bundle 経由で読めない環境に備え、Info.plist ファイルの直接読みも併用する。
  private static func altAppGroups() -> [String] {
    var groups: [String] = []
    func addAll(_ values: [String]?) {
      for id in values ?? [] where !id.isEmpty && !groups.contains(id) {
        groups.append(id)
      }
    }
    addAll(Bundle.main.infoDictionary?["ALTAppGroups"] as? [String])
    let hostURL = hostBundleURL()
    if hostURL != Bundle.main.bundleURL {
      addAll(Bundle(url: hostURL)?.infoDictionary?["ALTAppGroups"] as? [String])
    }
    // 直接読み（Bundle のキャッシュや解決失敗への保険）
    for base in [Bundle.main.bundleURL, hostURL] {
      let plistURL = base.appendingPathComponent("Info.plist")
      if let dict = NSDictionary(contentsOf: plistURL) as? [String: Any] {
        addAll(dict["ALTAppGroups"] as? [String])
      }
    }
    return groups
  }

  // MARK: - プロビジョニングプロファイル

  /// 自バンドルとホストの embedded.mobileprovision を plist 化して返す。
  private static func provisioningProfiles() -> [[String: Any]] {
    var urls: [URL] = []
    if let own = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision") {
      urls.append(own)
    }
    let hostProfile = hostBundleURL().appendingPathComponent("embedded.mobileprovision")
    if !urls.contains(hostProfile) {
      urls.append(hostProfile)
    }
    var profiles: [[String: Any]] = []
    for url in urls {
      guard let data = try? Data(contentsOf: url),
            let text = String(data: data, encoding: .isoLatin1),
            let start = text.range(of: "<?xml"),
            let end = text.range(of: "</plist>") else {
        continue
      }
      let plistText = String(text[start.lowerBound..<end.upperBound])
      guard let plistData = plistText.data(using: .utf8),
            let plist = (try? PropertyListSerialization.propertyList(from: plistData, format: nil)) as? [String: Any] else {
        continue
      }
      profiles.append(plist)
    }
    return profiles
  }

  private static func entitledGroupIDs() -> [String] {
    var groups: [String] = []
    for plist in provisioningProfiles() {
      guard let entitlements = plist["Entitlements"] as? [String: Any],
            let values = entitlements["com.apple.security.application-groups"] as? [String] else {
        continue
      }
      for id in values where !id.isEmpty && !groups.contains(id) {
        groups.append(id)
      }
    }
    return groups
  }

  /// Team ID（プロファイルの TeamIdentifier、無ければ application-identifier の接頭辞）。
  private static func teamID() -> String? {
    for plist in provisioningProfiles() {
      if let teams = plist["TeamIdentifier"] as? [String], let first = teams.first, !first.isEmpty {
        return first
      }
      if let entitlements = plist["Entitlements"] as? [String: Any] {
        if let team = entitlements["com.apple.developer.team-identifier"] as? String, !team.isEmpty {
          return team
        }
        if let appID = entitlements["application-identifier"] as? String,
           let dot = appID.firstIndex(of: ".") {
          let prefix = String(appID[..<dot])
          if !prefix.isEmpty {
            return prefix
          }
        }
      }
    }
    return nil
  }
}
