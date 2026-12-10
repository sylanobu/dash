import ActivityKit
import ExpoModulesCore
import Foundation
import WidgetKit

// タイマー Live Activity のブリッジ（Phase 45 + Phase 46）。
// 経過時間はウィジェット側の timerInterval テキストが自動更新するため、
// ここからの更新は開始・一時停止・再開・終了と進捗数字の変化だけ。
// プッシュ更新は使わない（ローカル更新のみ）。
// Phase 46: App Group UserDefaults の読み書き（認証共有・保留アクション）と
// 既存 Activity の採用判定用アクセサを追加。
public class DashLiveActivityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DashLiveActivity")

    Function("getResolvedAppGroupID") { () -> String in
      AppGroupResolver.resolvedID()
    }

    Function("getAppGroupValue") { (key: String) -> String? in
      for id in AppGroupResolver.candidateIDs() {
        if let value = UserDefaults(suiteName: id)?.string(forKey: key) {
          return value
        }
      }
      return nil
    }

    // 設定診断用: 候補 suite の一覧と、suite 指定での読み取り。
    // どの入れ物にスナップショット／ウィジェット診断があるかを候補別に確かめる。
    Function("getAppGroupCandidates") { () -> [String] in
      AppGroupResolver.candidateIDs()
    }

    Function("getAppGroupValueFrom") { (suite: String, key: String) -> String? in
      UserDefaults(suiteName: suite)?.string(forKey: key)
    }

    Function("setAppGroupValue") { (key: String, value: String) in
      for id in AppGroupResolver.candidateIDs() {
        UserDefaults(suiteName: id)?.set(value, forKey: key)
      }
    }

    Function("removeAppGroupValue") { (key: String) in
      for id in AppGroupResolver.candidateIDs() {
        UserDefaults(suiteName: id)?.removeObject(forKey: key)
      }
    }

    // スナップショット書き込み後のタイムライン再読込。
    // ExtensionStorage 経由のリロードに依存しないための自前経路。
    Function("reloadWidgetTimelines") { () in
      WidgetCenter.shared.reloadAllTimelines()
    }

    Function("areLiveActivitiesEnabled") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    Function("getTimerActivityCount") { () -> Int in
      Activity<TimerActivityAttributes>.activities.count
    }

    Function("getTimerActivityMaterial") { () -> String in
      Activity<TimerActivityAttributes>.activities.first?.attributes.materialName ?? ""
    }

    Function("getTimerActivityStartEpochMs") { () -> Double in
      Activity<TimerActivityAttributes>.activities.first?.content.state.startEpochMs ?? 0
    }

    AsyncFunction("startTimerActivity") { (
      materialName: String,
      startEpochMs: Double,
      accumulatedSeconds: Double,
      remainingCount: Int,
      doneMinutes: Int,
      totalMinutes: Int,
      taskId: String,
      taskName: String
    ) -> String? in
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
      // 重複防止: 既存のタイマー Activity はすべて終了してから開始する
      for activity in Activity<TimerActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      let attributes = TimerActivityAttributes(materialName: materialName, taskName: taskName.isEmpty ? nil : taskName)
      let state = TimerActivityAttributes.ContentState(
        isPaused: false,
        startEpochMs: startEpochMs,
        accumulatedSeconds: accumulatedSeconds,
        remainingCount: remainingCount,
        doneMinutes: doneMinutes,
        totalMinutes: totalMinutes,
        taskId: taskId.isEmpty ? nil : taskId
      )
      do {
        let activity = try Activity.request(
          attributes: attributes,
          content: ActivityContent(state: state, staleDate: nil),
          pushType: nil
        )
        return activity.id
      } catch {
        return nil
      }
    }

    AsyncFunction("updateTimerActivity") { (
      isPaused: Bool,
      startEpochMs: Double,
      accumulatedSeconds: Double,
      remainingCount: Int,
      doneMinutes: Int,
      totalMinutes: Int,
      taskId: String
    ) -> Bool in
      guard let activity = Activity<TimerActivityAttributes>.activities.first else {
        return false
      }
      let state = TimerActivityAttributes.ContentState(
        isPaused: isPaused,
        startEpochMs: startEpochMs,
        accumulatedSeconds: accumulatedSeconds,
        remainingCount: remainingCount,
        doneMinutes: doneMinutes,
        totalMinutes: totalMinutes,
        taskId: taskId.isEmpty ? nil : taskId
      )
      await activity.update(ActivityContent(state: state, staleDate: nil))
      return true
    }

    AsyncFunction("endTimerActivity") { () in
      for activity in Activity<TimerActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }

    // Phase 46: タイマー開始バナー（アプリが前面の間は出さない）
    AsyncFunction("postTimerStartNotification") { (
      name: String,
      enabled: Bool
    ) -> Bool in
      await TimerStartBanner.post(name: name, enabled: enabled)
    }

    Function("removeTimerStartNotification") { () in
      TimerStartBanner.remove()
    }

    // Phase 46: BG 定期チェック（プッシュ代替）
    Function("setBackgroundCheckSettings") { (
      enabled: Bool,
      intervalMinutes: Int
    ) in
      DashBackgroundCheck.setSettings(
        enabled: enabled,
        intervalMinutes: intervalMinutes
      )
    }

    Function("getBackgroundCheckLastCheckedAt") { () -> Double in
      DashBackgroundCheck.lastCheckedAtMs()
    }

    Function("getBackgroundNotifyHistory") { () -> String in
      DashBackgroundCheck.historyJson()
    }

    Function("getBackgroundRefreshStatus") { () -> String in
      DashBackgroundCheck.refreshStatus()
    }

    AsyncFunction("runBackgroundCheckNow") { () -> String in
      await DashBackgroundCheck.runCheckNowJson()
    }
  }
}
