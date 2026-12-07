import ActivityKit
import ExpoModulesCore
import Foundation

// Phase 45: タイマー Live Activity のブリッジ。
// 経過時間はウィジェット側の timerInterval テキストが自動更新するため、
// ここからの更新は開始・一時停止・再開・終了と進捗数字の変化だけ。
// プッシュ更新は使わない（ローカル更新のみ）。
public class DashLiveActivityModule: Module {
  public func definition() -> ModuleDefinition {
    Name("DashLiveActivity")

    Function("getResolvedAppGroupID") { () -> String in
      AppGroupResolver.resolvedID()
    }

    Function("areLiveActivitiesEnabled") { () -> Bool in
      ActivityAuthorizationInfo().areActivitiesEnabled
    }

    Function("getTimerActivityCount") { () -> Int in
      Activity<TimerActivityAttributes>.activities.count
    }

    AsyncFunction("startTimerActivity") { (
      materialName: String,
      startEpochMs: Double,
      accumulatedSeconds: Double,
      remainingCount: Int,
      doneMinutes: Int,
      totalMinutes: Int
    ) -> String? in
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
      // 重複防止: 既存のタイマー Activity はすべて終了してから開始する
      for activity in Activity<TimerActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
      let attributes = TimerActivityAttributes(materialName: materialName)
      let state = TimerActivityAttributes.ContentState(
        isPaused: false,
        startEpochMs: startEpochMs,
        accumulatedSeconds: accumulatedSeconds,
        remainingCount: remainingCount,
        doneMinutes: doneMinutes,
        totalMinutes: totalMinutes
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
      totalMinutes: Int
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
        totalMinutes: totalMinutes
      )
      await activity.update(ActivityContent(state: state, staleDate: nil))
      return true
    }

    AsyncFunction("endTimerActivity") { () in
      for activity in Activity<TimerActivityAttributes>.activities {
        await activity.end(nil, dismissalPolicy: .immediate)
      }
    }
  }
}
