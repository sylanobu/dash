import Foundation
import UIKit
import UserNotifications

// Phase 46: ローカル通知の投稿ヘルパー（タイマー開始バナー＋BG 新着通知）。
// サーバープッシュは使わない（無料 Personal Team では aps-environment に
// 署名できないため）。許可が無い場合は静かに何もしない。

enum DashNotifier {
  static func authorizationGranted() async -> Bool {
    await withCheckedContinuation { continuation in
      UNUserNotificationCenter.current().getNotificationSettings { settings in
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral:
          continuation.resume(returning: true)
        default:
          continuation.resume(returning: false)
        }
      }
    }
  }

  @discardableResult
  static func post(
    title: String,
    body: String,
    identifier: String,
    threadIdentifier: String
  ) async -> Bool {
    guard await authorizationGranted() else { return false }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = nil
    content.threadIdentifier = threadIdentifier
    let request = UNNotificationRequest(
      identifier: identifier,
      content: content,
      trigger: nil
    )
    return await withCheckedContinuation { continuation in
      UNUserNotificationCenter.current().add(request) { error in
        continuation.resume(returning: error == nil)
      }
    }
  }
}

/// タイマー開始バナー（新規セッション開始時のみ。再開では出さない）
enum TimerStartBanner {
  static let identifier = "dash-timer-start"

  /// アプリが前面（アクティブ）の間は出さない（開始操作を見ているため）
  static func post(name: String, enabled: Bool) async -> Bool {
    guard enabled else { return false }
    let state = await MainActor.run { UIApplication.shared.applicationState }
    guard state != .active else { return false }
    let body = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return await DashNotifier.post(
      title: "タイマー開始",
      body: body.isEmpty ? "学習" : body,
      identifier: identifier,
      threadIdentifier: "dash-timer"
    )
  }

  static func remove() {
    let center = UNUserNotificationCenter.current()
    center.removeDeliveredNotifications(withIdentifiers: [identifier])
    center.removePendingNotificationRequests(withIdentifiers: [identifier])
  }
}
