import { NativeModule, registerWebModule } from 'expo';

// Web では Live Activity は使えない。全て無効値で返すスタブ。
class DashLiveActivityModule extends NativeModule {
  getResolvedAppGroupID(): string {
    return 'group.work.shirakatahidenobu.musedash';
  }
  areLiveActivitiesEnabled(): boolean {
    return false;
  }
  getTimerActivityCount(): number {
    return 0;
  }
  async startTimerActivity(): Promise<string | null> {
    return null;
  }
  async updateTimerActivity(): Promise<boolean> {
    return false;
  }
  async endTimerActivity(): Promise<void> {}
}

export default registerWebModule(DashLiveActivityModule, 'DashLiveActivityModule');
