import { isoJstFromEpochMs } from './date';
import type { MutationKind } from './offlineQueue';

/**
 * Phase 46: ウィジェット直接操作の保留アクション（純粋ロジック）。
 *
 * ウィジェット側の Intent は、楽観表示をスナップショットへ反映したうえで
 * アクションを App Group のキュー（dashWidgetPendingActions）へ積み、
 * その場で API 送信も試みる。送信できなかった分はアプリが
 * フォアグラウンド復帰時にここで計画した順序で offlineQueue の
 * runMutation へ流す（二重開始は recordStart の採用ロジックが防ぐ）。
 *
 * 一時停止・再開はセグメントモデル: 一時停止＝recordStop、
 * 再開＝recordStart（新しい区間）。一時停止中の終了は記録操作を
 * 伴わないため、計画では送信なしで処理済みにする。
 */

export type WidgetActionKind =
  | 'toggle'
  | 'timerStart'
  | 'timerPause'
  | 'timerResume'
  | 'timerStop'
  | 'addTask';

export interface WidgetPendingAction {
  actionId: string;
  kind: WidgetActionKind;
  taskId?: string;
  done?: boolean;
  name?: string;
  materialId?: string | null;
  material?: string;
  subject?: string;
  tempId?: string;
  startedAtEpochMs?: number;
  recordId?: string;
  stoppedAtEpochMs?: number;
  /** 一時停止・再開: 区間合計 ms */
  accumulatedMs?: number;
  /** 一時停止: 閉じた区間の開始時刻 */
  segmentStartedAtEpochMs?: number;
  pausedAtEpochMs?: number;
  /** timerStop が一時停止中からの終了か（記録操作なし） */
  paused?: boolean;
  /** addTask: 課題名 */
  title?: string;
  /** addTask: 提出期限 YYYY-MM-DD */
  dueDate?: string;
  /** addTask: 目安時間（分） */
  estMinutes?: number;
  createdAtEpochMs: number;
}

const KINDS: WidgetActionKind[] = [
  'toggle',
  'timerStart',
  'timerPause',
  'timerResume',
  'timerStop',
  'addTask',
];

function isAction(x: unknown): x is WidgetPendingAction {
  if (!x || typeof x !== 'object') return false;
  const a = x as Record<string, unknown>;
  return (
    typeof a.actionId === 'string' &&
    typeof a.kind === 'string' &&
    KINDS.includes(a.kind as WidgetActionKind) &&
    typeof a.createdAtEpochMs === 'number'
  );
}

/** App Group の JSON 文字列から保留アクションを読む（壊れていれば空） */
export function parsePendingActions(
  json: string | null | undefined
): WidgetPendingAction[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isAction)
      .sort((a, b) => a.createdAtEpochMs - b.createdAtEpochMs);
  } catch {
    return [];
  }
}

/**
 * ウィジェット側の保留トグルをタスク一覧へ重ねる（純粋ロジック）。
 * ウィジェットでチェックして即アプリを開いたとき、キャッシュや
 * サーバー取得（保留がまだ送信されていない）が未チェックのまま
 * 描画されて巻き戻って見えるのを防ぐ。同一タスクは最後の操作が勝つ。
 */
export function applyWidgetPendingToggles<
  T extends { id: string; done: boolean }
>(list: T[], actions: WidgetPendingAction[]): T[] {
  const byId = new Map<string, boolean>();
  for (const a of actions) {
    if (a.kind === 'toggle' && a.taskId) byId.set(a.taskId, !!a.done);
  }
  if (!byId.size) return list;
  return list.map((t) =>
    byId.has(t.id) ? { ...t, done: byId.get(t.id) as boolean } : t
  );
}

export interface FlushOp {
  actionId: string;
  kind: MutationKind;
  payload: Record<string, unknown>;
  label: string;
}

export interface FlushPlan {
  ops: FlushOp[];
  /** 送信なしで処理済みにできるアクション（一時停止中の終了など） */
  handledActionIds: string[];
}

function startPayload(a: WidgetPendingAction): Record<string, unknown> {
  return {
    name: a.name || '',
    materialId: a.materialId ?? null,
    // タスクの科目は教材の有無によらず記録へ写す（単独タスクは科目が判定の軸）
    subject: a.subject || '',
    // Worker が科目をタスクから引き直す保険（科目が欠けた保留アクション用）
    ...(a.taskId ? { taskId: a.taskId } : {}),
    tempId: a.tempId,
    startedAt: isoJstFromEpochMs(a.startedAtEpochMs ?? a.createdAtEpochMs),
    // タスク自体が教材（教材 ID＝タスク ID）のとき教材名はタスク名
    // （旧ウィジェットが親名を積んだ保留アクションも寄せ直す）
    material:
      a.materialId && a.taskId && a.materialId === a.taskId
        ? a.name || ''
        : a.material || '',
  };
}

/**
 * 保留アクションを runMutation へ流す計画に変換する。
 * - toggle: 冪等な done 設定をそのまま送る
 * - timerStart / timerResume: tempId と実開始時刻を持たせ、応答喪失時は
 *   recordStart の採用ロジック（同名・5分以内・計測中記録のみ）で
 *   二重開始を防ぐ。再開は閉じた区間と混ざらない。
 * - timerPause / timerStop（計測中）: recordStop。recordId が一時 ID でも
 *   offlineQueue の idMap が解決する。
 * - timerStop（一時停止中）: 区間は一時停止時に閉じ済みのため送信なし。
 * - addTask: 課題追加（/api/kadai/add と同じ形）。
 */
export function planFlushDetailed(
  actions: WidgetPendingAction[]
): FlushPlan {
  const ops: FlushOp[] = [];
  const handledActionIds: string[] = [];
  for (const a of actions) {
    handledActionIds.push(a.actionId);
    if (a.kind === 'toggle' && a.taskId) {
      ops.push({
        actionId: a.actionId,
        kind: 'toggle',
        payload: { id: a.taskId, done: a.done === true },
        label: 'タスク完了（ウィジェット）',
      });
    } else if (
      (a.kind === 'timerStart' || a.kind === 'timerResume') &&
      a.name &&
      a.tempId
    ) {
      ops.push({
        actionId: a.actionId,
        kind: 'recordStart',
        payload: startPayload(a),
        label:
          a.kind === 'timerResume'
            ? 'タイマー再開（ウィジェット）'
            : 'タイマー開始（ウィジェット）',
      });
    } else if (a.kind === 'timerPause' && a.recordId) {
      ops.push({
        actionId: a.actionId,
        kind: 'recordStop',
        payload: {
          id: a.recordId,
          stoppedAt: isoJstFromEpochMs(
            a.stoppedAtEpochMs ?? a.pausedAtEpochMs ?? a.createdAtEpochMs
          ),
        },
        label: 'タイマー一時停止（ウィジェット）',
      });
    } else if (a.kind === 'timerStop' && a.recordId && a.paused !== true) {
      ops.push({
        actionId: a.actionId,
        kind: 'recordStop',
        payload: {
          id: a.recordId,
          stoppedAt: isoJstFromEpochMs(a.stoppedAtEpochMs ?? a.createdAtEpochMs),
        },
        label: 'タイマー終了（ウィジェット）',
      });
    } else if (a.kind === 'addTask' && a.title && a.title.trim()) {
      ops.push({
        actionId: a.actionId,
        kind: 'kadaiAdd',
        payload: {
          title: a.title.trim(),
          due: a.dueDate || '',
          est:
            a.estMinutes && a.estMinutes > 0 ? String(Math.round(a.estMinutes)) : '',
          date: '',
        },
        label: '課題の追加（ショートカット）',
      });
    }
  }
  return { ops, handledActionIds };
}

export function planFlush(actions: WidgetPendingAction[]): FlushOp[] {
  return planFlushDetailed(actions).ops;
}
