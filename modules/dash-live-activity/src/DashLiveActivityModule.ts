import { NativeModule, requireOptionalNativeModule } from 'expo';

declare class DashLiveActivityModule extends NativeModule {
  /** 署名後の実際の App Group ID（プロファイルから解決、失敗時はコード上の ID） */
  getResolvedAppGroupID(): string;
  /** Phase 46: App Group UserDefaults の読み書き（認証共有・保留アクション用） */
  getAppGroupValue(key: string): string | null;
  /** 設定診断用: 候補 suite 一覧と suite 指定読み取り（旧ビルドでは未搭載） */
  getAppGroupCandidates(): string[];
  getAppGroupValueFrom(suite: string, key: string): string | null;
  setAppGroupValue(key: string, value: string): void;
  removeAppGroupValue(key: string): void;
  /** スナップショット書き込み後のタイムライン再読込（次回 .ipa 以降） */
  reloadWidgetTimelines(): void;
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
    taskId: string,
    taskName: string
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
  /** Phase 46: タイマー開始バナー（アプリが前面の間は出さない） */
  postTimerStartNotification(name: string, enabled: boolean): Promise<boolean>;
  removeTimerStartNotification(): void;
  /** Phase 46: BG 定期チェック（プッシュ代替） */
  setBackgroundCheckSettings(enabled: boolean, intervalMinutes: number): void;
  getBackgroundCheckLastCheckedAt(): number;
  getBackgroundNotifyHistory(): string;
  getBackgroundRefreshStatus(): string;
  runBackgroundCheckNow(): Promise<string>;
}

// Expo Go やモジュール未搭載の旧ビルドでも起動を壊さないため、
// 必須取得（requireNativeModule）ではなく任意取得にする。
// 未搭載時は null を返し、呼び出し側は全て無効化する。
export default requireOptionalNativeModule<DashLiveActivityModule>('DashLiveActivity');
