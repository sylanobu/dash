import { Platform } from 'react-native';
import { prefEnabled } from './prefs';

/**
 * Phase 46: タイマー開始の通知バナー（新規セッション開始時のみ）。
 *
 * - 投稿はネイティブ側（DashLiveActivity モジュール）が行う。
 *   アプリがアクティブな間はネイティブ側が投稿を止めるため、
 *   アプリ内から開始したときはバナーが出ない。
 * - 再開（一時停止からの再開）では呼ばない。
 * - 終了・完了時は removeTimerStartBanner で配信済みを取り消す。
 * - ウィジェット／ショートカット／コントロールセンターからの開始は
 *   アプリ側 Swift（WidgetActionStore）のフックが同じバナーを出す。
 */

type LiveActivityModule =
  typeof import('../../modules/dash-live-activity/src/DashLiveActivityModule').default;

let modCache: LiveActivityModule | null | undefined;
function liveActivityModule(): LiveActivityModule | null {
  if (Platform.OS !== 'ios') return null;
  if (modCache !== undefined) return modCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    modCache = require('../../modules/dash-live-activity/src/DashLiveActivityModule')
      .default as LiveActivityModule;
  } catch {
    modCache = null;
  }
  return modCache;
}

/** 新規セッション開始時にバナーを出す（設定 OFF・許可なし・前面表示中は出ない） */
export function postTimerStartBanner(name: string): void {
  if (!prefEnabled('timerStartNotify')) return;
  const m = liveActivityModule();
  if (!m) return;
  void m.postTimerStartNotification(name, true).catch(() => {});
}

/** タイマー終了時に配信済みバナーを消す */
export function removeTimerStartBanner(): void {
  const m = liveActivityModule();
  if (!m) return;
  try {
    m.removeTimerStartNotification();
  } catch {
    /* noop */
  }
}
