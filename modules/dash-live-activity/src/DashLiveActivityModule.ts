import { NativeModule, requireNativeModule } from 'expo';

declare class DashLiveActivityModule extends NativeModule {
  /** 署名後の実際の App Group ID（プロファイルから解決、失敗時はコード上の ID） */
  getResolvedAppGroupID(): string;
  areLiveActivitiesEnabled(): boolean;
  getTimerActivityCount(): number;
  startTimerActivity(
    materialName: string,
    startEpochMs: number,
    accumulatedSeconds: number,
    remainingCount: number,
    doneMinutes: number,
    totalMinutes: number
  ): Promise<string | null>;
  updateTimerActivity(
    isPaused: boolean,
    startEpochMs: number,
    accumulatedSeconds: number,
    remainingCount: number,
    doneMinutes: number,
    totalMinutes: number
  ): Promise<boolean>;
  endTimerActivity(): Promise<void>;
}

export default requireNativeModule<DashLiveActivityModule>('DashLiveActivity');
