import SwiftUI
import WidgetKit

@main
struct DashWidgetBundle: WidgetBundle {
  var body: some Widget {
    DashTasksWidget()
    DashScheduleWidget()
    DashCountdownWidget()
    TimerLiveActivityWidget()
    DashControlWidget()
    DashTimerControlWidget()
    DashAddTaskControlWidget()
  }
}
