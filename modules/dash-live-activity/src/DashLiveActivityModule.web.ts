import { NativeModule, registerWebModule } from 'expo';

// Web では Live Activity は使えない。全て無効値で返すスタブ。
class DashLiveActivityModule extends NativeModule {
  getResolvedAppGroupID(): string {
    return 'group.work.shirakatahidenobu.musedash';
  }
  getAppGroupValue(): string | null {
    return null;
  }
  getAppGroupCandidates(): string[] {
    return ['group.work.shirakatahidenobu.musedash'];
  }
  getAppGroupValueFrom(): string | null {
    return null;
  }
  setAppGroupValue(): void {}
  removeAppGroupValue(): void {}
  areLiveActivitiesEnabled(): boolean {
    return false;
  }
  getTimerActivityCount(): number {
    return 0;
  }
  getTimerActivityMaterial(): string {
    return '';
  }
  getTimerActivityStartEpochMs(): number {
    return 0;
  }
  async startTimerActivity(): Promise<string | null> {
    return null;
  }
  async updateTimerActivity(): Promise<boolean> {
    return false;
  }
  async endTimerActivity(): Promise<void> {}
  async postTimerStartNotification(): Promise<boolean> {
    return false;
  }
  removeTimerStartNotification(): void {}
  setBackgroundCheckSettings(): void {}
  getBackgroundCheckLastCheckedAt(): number {
    return 0;
  }
  getBackgroundNotifyHistory(): string {
    return '[]';
  }
  getBackgroundRefreshStatus(): string {
    return 'unavailable';
  }
  async runBackgroundCheckNow(): Promise<string> {
    return '{"ok":false,"notified":0}';
  }
}

export default registerWebModule(DashLiveActivityModule, 'DashLiveActivityModule');
