import SwiftUI
import WidgetKit

@main
struct DashWidgetBundle: WidgetBundle {
  var body: some Widget {
    DashTasksWidget()
    TimerLiveActivityWidget()
    DashControlWidget()
    DashTimerControlWidget()
  }
}
