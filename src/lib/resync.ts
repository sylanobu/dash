import { useEffect } from 'react';
import {
  DashData,
  MonthResponse,
  MonthlySheetResponse,
  RecordSheetResponse,
  StatsResponse,
  fetchData,
  fetchMonth,
  fetchMonthlySheet,
  fetchRecordSheet,
  fetchStats,
} from './api';
import { resyncCalendar } from './calStore';
import { saveDataCache, saveMonthCache, saveStatsCache } from './dataCache';
import { addDays, mondayOf, taskTodayJst } from './date';
import { refreshDeadlineNotifications } from './deadlineNotify';
import { refreshMorningNotification } from './morningNotify';
import { FlushResult, flushQueue } from './offlineQueue';
import { syncOpenRecord } from './timerStore';

/**
 * Phase 42: 再同期の共通経路。
 *
 * - 各タブの引っ張り再同期は、そのページの handler だけを呼ぶ。
 * - 設定の「すべて再同期」は、予定・タスク/課題・記録・統計・
 *   学習記録表・月間計画表を中央で取得し直し、表示中（マウント済み）の
 *   全画面へも通知して、各画面が自分の表示範囲（選択中の月など）を
 *   最新化できるようにする。未表示の画面は次に開いたときに通常取得する。
 * - 時間割ページ内には引っ張り再同期を付けない（ドラッグ等の
 *   ジェスチャ競合でバグる可能性があるため）。ただし時間割が読む
 *   calStore は、カレンダーページの引っ張り再同期と設定の全再同期で
 *   更新されるので、次に開いた時間割には新しい予定が出る。
 */
export type ResyncScope = 'home' | 'kadai' | 'calendar' | 'stats' | 'settings';

export interface ResyncPayload {
  /** 設定の「すべて再同期」から呼ばれたか */
  all?: boolean;
  /** 中央取得した今週の月曜（all のとき） */
  monday?: string;
  /** 中央取得した当月（all のとき） */
  ym?: string;
  data?: DashData;
  /** data の取得を開始した時刻（古い取得でローカル開始を消さないため） */
  fetchedAtMs?: number;
  month?: MonthResponse;
  stats?: StatsResponse;
  recordSheet?: RecordSheetResponse;
  monthlySheet?: MonthlySheetResponse;
}

type ResyncHandler = (payload: ResyncPayload) => Promise<void> | void;

const handlers = new Map<ResyncScope, Set<ResyncHandler>>();
const inflight = new Map<ResyncScope | 'all', Promise<void>>();

/** 画面側の再同期 handler を登録する（アンマウントで解除） */
export function useResyncHandler(
  scope: ResyncScope,
  handler: ResyncHandler
): void {
  useEffect(() => {
    let set = handlers.get(scope);
    if (!set) {
      set = new Set();
      handlers.set(scope, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }, [scope, handler]);
}

async function notify(
  scopes: ResyncScope[],
  payload: ResyncPayload
): Promise<unknown[]> {
  const targets = scopes.flatMap((scope) =>
    Array.from(handlers.get(scope) || [])
  );
  const results = await Promise.allSettled(
    targets.map((handler) => handler(payload))
  );
  return results
    .filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    )
    .map((r) => r.reason);
}

async function resyncEverything(): Promise<void> {
  const today = taskTodayJst();
  const monday = mondayOf(today);
  const ym = today.slice(0, 7);

  // Phase 44: 取得の前に未送信の書き込みを送る（楽観表示と
  // サーバー状態が食い違ったまま上書きされないように）
  await flushQueue().catch(() => {});

  // 一部が失敗しても、取れたものは画面へ反映してから失敗を返す。
  const fetchedAtMs = Date.now();
  const [calendar, data, month, stats, recordSheet, monthlySheet] =
    await Promise.allSettled([
      resyncCalendar(),
      fetchData(),
      fetchMonth(ym),
      fetchStats(),
      fetchRecordSheet(monday, addDays(monday, 6)),
      fetchMonthlySheet(ym),
    ]);

  const payload: ResyncPayload = { all: true, monday, ym, fetchedAtMs };
  if (data.status === 'fulfilled') {
    payload.data = data.value;
    syncOpenRecord(data.value.openRecord, fetchedAtMs);
    // Phase 47: 取得成功分は読み取りキャッシュへ保存する
    void saveDataCache(data.value);
  }
  if (month.status === 'fulfilled') {
    payload.month = month.value;
    void saveMonthCache(ym, month.value);
  }
  if (stats.status === 'fulfilled') {
    payload.stats = stats.value;
    void saveStatsCache(stats.value);
  }
  if (recordSheet.status === 'fulfilled') {
    payload.recordSheet = recordSheet.value;
  }
  if (monthlySheet.status === 'fulfilled') {
    payload.monthlySheet = monthlySheet.value;
  }

  const centralErrors = [
    calendar,
    data,
    month,
    stats,
    recordSheet,
    monthlySheet,
  ]
    .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    .map((r) => r.reason);
  const handlerErrors = await notify(
    ['home', 'kadai', 'calendar', 'stats', 'settings'],
    payload
  );
  // Phase 44: 最新のタスク件数で朝の通知を張り直す
  void refreshMorningNotification();
  // Phase 46: 締切リマインダーを最新データで張り直す（完了済みは消える）
  void refreshDeadlineNotifications({
    data: payload.data,
    force: true,
  });
  const errors = [...centralErrors, ...handlerErrors];
  if (errors.length) {
    throw errors[0] instanceof Error
      ? errors[0]
      : new Error('再同期に失敗しました');
  }
}

/**
 * 再同期を実行する。同じ範囲の同時実行は1つにまとめる。
 * scope='all' は設定の「すべて再同期」、それ以外は各ページの
 * 引っ張り再同期用。
 */
export function requestResync(scope: ResyncScope | 'all'): Promise<void> {
  const existing = inflight.get(scope);
  if (existing) return existing;
  const run =
    scope === 'all'
      ? resyncEverything()
      : // Phase 44: ページ単位の再同期でも、先に未送信を送ってから取得する
        flushQueue()
          .catch(() => {})
          .then(() => notify([scope], {}))
          .then((errors) => {
            void refreshMorningNotification();
            void refreshDeadlineNotifications({ force: true });
            if (errors.length) {
              throw errors[0] instanceof Error
                ? errors[0]
                : new Error('再同期に失敗しました');
            }
          });
  const tracked: Promise<void> = run.finally(() => {
    if (inflight.get(scope) === tracked) inflight.delete(scope);
  });
  inflight.set(scope, tracked);
  return tracked;
}

/**
 * Phase 44: 未送信キューを送信し、送信できた分があれば全再同期で
 * 画面をサーバー状態へ寄せる。フォアグラウンド復帰・定期リトライ・
 * 設定の「今すぐ送信」から呼ぶ。
 */
export async function flushOfflineQueue(): Promise<FlushResult> {
  const r = await flushQueue();
  if (r.processed > 0) {
    await requestResync('all').catch(() => {});
  } else {
    void refreshMorningNotification();
    void refreshDeadlineNotifications();
  }
  return r;
}
