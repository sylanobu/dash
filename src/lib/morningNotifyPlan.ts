import { fmtDurMin, pad } from './date';

export type NotifyPermission =
  | 'granted'
  | 'denied'
  | 'undetermined'
  | 'unavailable';

export interface MorningNotifyState {
  permission: NotifyPermission;
  /** 次回通知時刻（epoch ms）。未予約は null */
  nextFireAt: number | null;
}

/**
 * Phase 44: 朝の通知のスケジュール計算（純粋関数）。
 * 対象は「次に来る 7:00 JST（厳密に未来）」。前夜に翌朝分を予約する
 * 運用のため、7:00 を過ぎていれば翌日 7:00 が対象になる。
 */

export interface MorningPlan {
  /** 通知時刻（epoch ms） */
  fireAt: number;
  /** 対象日（YYYY-MM-DD, JST） */
  date: string;
  /** 対象が今日なら true（fetchData の todayTasks で件数が分かる） */
  isToday: boolean;
}

const JST_OFFSET_MS = 9 * 3600 * 1000;

function ymd(y: number, m0: number, d: number): string {
  return `${y}-${pad(m0 + 1)}-${pad(d)}`;
}

export function nextMorningPlan(nowMs: number): MorningPlan {
  const jst = new Date(nowMs + JST_OFFSET_MS);
  const y = jst.getUTCFullYear();
  const m = jst.getUTCMonth();
  const d = jst.getUTCDate();
  const today7 = Date.UTC(y, m, d, 7, 0, 0) - JST_OFFSET_MS;
  if (nowMs < today7) {
    return { fireAt: today7, date: ymd(y, m, d), isToday: true };
  }
  const tomorrow7 = today7 + 24 * 3600 * 1000;
  const tj = new Date(tomorrow7 + JST_OFFSET_MS);
  return {
    fireAt: tomorrow7,
    date: ymd(tj.getUTCFullYear(), tj.getUTCMonth(), tj.getUTCDate()),
    isToday: false,
  };
}

/** 通知本文: 「今日のタスク N件（目安 X）」 */
export function morningBody(count: number, totalMin: number): string {
  if (count <= 0) return '今日のタスクはありません';
  if (totalMin > 0) return `今日のタスク ${count}件（目安 ${fmtDurMin(totalMin)}）`;
  return `今日のタスク ${count}件`;
}
