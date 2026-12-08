import Foundation

// Phase 45: App Group ID の解決。
//
// コード上の ID は group.work.shirakatahidenobu.musedash だが、SideStore の
// 署名で権限側のグループ ID が書き換えられる場合に備え、埋め込み
// プロビジョニングプロファイル（embedded.mobileprovision）の
// Entitlements から実際のグループ ID を読み取り、そちらを優先する。
// ウィジェット拡張側 targets/widget/AppGroupResolver.swift と同一実装。
enum AppGroupResolver {
  static let codedID = "group.work.shirakatahidenobu.musedash"

  static func resolvedID() -> String {
    entitledGroupID() ?? codedID
  }

  static func candidateIDs() -> [String] {
    var ids: [String] = []
    if let entitled = entitledGroupID() {
      ids.append(entitled)
    }
    if !ids.contains(codedID) {
      ids.append(codedID)
    }
    return ids
  }

  private static func entitledGroupID() -> String? {
    guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
          let data = try? Data(contentsOf: url),
          let text = String(data: data, encoding: .isoLatin1),
          let start = text.range(of: "<?xml"),
          let end = text.range(of: "</plist>") else {
      return nil
    }
    let plistText = String(text[start.lowerBound..<end.upperBound])
    guard let plistData = plistText.data(using: .utf8),
          let plist = (try? PropertyListSerialization.propertyList(from: plistData, format: nil)) as? [String: Any],
          let entitlements = plist["Entitlements"] as? [String: Any],
          let groups = entitlements["com.apple.security.application-groups"] as? [String] else {
      return nil
    }
    return groups.first
  }
}
