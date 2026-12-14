import type { NotifyPermission } from './morningNotifyPlan';

export type { NotifyPermission };

/**
 * Phase 46: 締切リマインダーのスケジュール計算（純粋関数）。
 *
 * - 対象は締切日 D が「明日〜14日後」の未完了タスク（due を持つもの）。
 * - 通知は D の前日 7:00 JST。D が明日で前日 7:00 を過ぎていれば
 *   60秒後に1回だけ出す（identifier は締切日ごとに固定なので二重にならない）。
 * - 締切日ごとに1通知へまとめ、本文はタイトルを並べて長すぎれば
 *   「ほかN件」で切り上げる。完了したタスクは対象から外れるため、
 *   再スケジュールで通知も消える。
 */

export interface DeadlineTaskLike {
  id: string;
  title: string;
  done: boolean;
  due: string | null;
}

export interface DeadlinePlanItem {
  /** 通知 identifier（dash-deadline-YYYY-MM-DD） */
  identifier: string;
  /** 締切日（YYYY-MM-DD, JST） */
  dueDate: string;
  /** 通知時刻（epoch ms） */
  fireAt: number;
  title: string;
  body: string;
  taskIds: string[];
}

export interface DeadlineNotifyState {
  permission: NotifyPermission;
  /** 次回通知時刻（epoch ms）。未予約は null */
  nextFireAt: number | null;
  /** 予約中の通知件数（締切日の数） */
  scheduledCount: number;
}

const JST_OFFSET_MS = 9 * 3600 * 1000;
/** 対象範囲: 明日〜14日後 */
export const DEADLINE_WINDOW_DAYS = 14;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** epoch ms → JST の YYYY-MM-DD */
export function jstYmd(nowMs: number): string {
  const d = new Date(nowMs + JST_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** YYYY-MM-DD に日数を足す（UTC 基準でタイムゾーンに依存しない） */
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** YYYY-MM-DD の 7:00 JST（epoch ms） */
export function jstSevenAmMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 7, 0, 0) - JST_OFFSET_MS;
}

function bodyFor(titles: string[]): string {
  const MAX = 90;
  const picked: string[] = [];
  let len = 0;
  for (const t of titles) {
    const add = (picked.length ? 1 : 0) + t.length;
    if (picked.length > 0 && len + add > MAX) break;
    picked.push(t);
    len += add;
  }
  const rest = titles.length - picked.length;
  const base = picked.join('、');
  return rest > 0 ? `${base}、ほか${rest}件` : base;
}

export function deadlineNotificationPlan(
  tasks: DeadlineTaskLike[],
  nowMs: number
): DeadlinePlanItem[] {
  // タスクの「今日」は午前3時切り替え（深夜0〜3時は前日基準で「明日」を数える）
  const today = jstYmd(nowMs - 3 * 3600 * 1000);
  const tomorrow = addDaysYmd(today, 1);
  const lastDay = addDaysYmd(today, DEADLINE_WINDOW_DAYS);
  const byDue = new Map<string, DeadlineTaskLike[]>();
  const seen = new Set<string>();
  for (const t of tasks) {
    if (t.done || !t.due) continue;
    const due = t.due.slice(0, 10);
    if (due < tomorrow || due > lastDay) continue;
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const list = byDue.get(due) || [];
    list.push(t);
    byDue.set(due, list);
  }
  const items: DeadlinePlanItem[] = [];
  for (const due of [...byDue.keys()].sort()) {
    const list = byDue.get(due) as DeadlineTaskLike[];
    let fireAt = jstSevenAmMs(addDaysYmd(due, -1));
    if (fireAt <= nowMs) {
      // 前日 7:00 を過ぎているのは締切が明日の場合だけ（それ以外は未来）。
      if (due !== tomorrow) continue;
      // 深夜0〜3時は「明日」=暦日の今日が締切。深夜に鳴らさず
      // その日の7:00に寄せる。それ以降は60秒後に1回出す
      // （張り直しでの先送り・重複は署名側で防ぐ）。
      const todaySeven = jstSevenAmMs(jstYmd(nowMs));
      fireAt = todaySeven > nowMs ? todaySeven : nowMs + 60000;
    }
    items.push({
      identifier: `dash-deadline-${due}`,
      dueDate: due,
      fireAt,
      title: '明日が締切です',
      body: bodyFor(list.map((t) => t.title)),
      taskIds: list.map((t) => t.id),
    });
  }
  return items;
}
