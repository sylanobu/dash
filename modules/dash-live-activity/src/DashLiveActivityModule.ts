import { NativeModule, requireNativeModule } from 'expo';

declare class DashLiveActivityModule extends NativeModule {
  /** 署名後の実際の App Group ID（プロファイルから解決、失敗時はコード上の ID） */
  getResolvedAppGroupID(): string;
  /** Phase 46: App Group UserDefaults の読み書き（認証共有・保留アクション用） */
  getAppGroupValue(key: string): string | null;
  setAppGroupValue(key: string, value: string): void;
  removeAppGroupValue(key: string): void;
  areLiveActivitiesEnabled(): boolean;
  getTimerActivityCount(): number;
  /** Phase 46: 既存 Activity の採用判定用（無ければ "" / 0） */
  getTimerActivityMaterial(): string;
  getTimerActivityStartEpochMs(): number;
  startTimerActivity(
    materialName: string,
    startEpochMs: number,
    accumulatedSeconds: number,
    remainingCount: number,
    doneMinutes: number,
    totalMinutes: number,
    taskId: string
  ): Promise<string | null>;
  updateTimerActivity(
    isPaused: boolean,
    startEpochMs: number,
    accumulatedSeconds: number,
    remainingCount: number,
    doneMinutes: number,
    totalMinutes: number,
    taskId: string
  ): Promise<boolean>;
  endTimerActivity(): Promise<void>;
}

export default requireNativeModule<DashLiveActivityModule>('DashLiveActivity');
