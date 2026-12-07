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
 */

export type WidgetActionKind = 'toggle' | 'timerStart' | 'timerStop';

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
  createdAtEpochMs: number;
}

const KINDS: WidgetActionKind[] = ['toggle', 'timerStart', 'timerStop'];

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

export interface FlushOp {
  actionId: string;
  kind: MutationKind;
  payload: Record<string, unknown>;
  label: string;
}

/**
 * 保留アクションを runMutation へ流す計画に変換する。
 * - toggle: 冪等な done 設定をそのまま送る
 * - timerStart: tempId と実開始時刻を持たせ、応答喪失時は
 *   recordStart の採用ロジック（同名・5分以内）で二重開始を防ぐ
 * - timerStop: recordId が一時 ID でも offlineQueue の idMap が解決する
 */
export function planFlush(actions: WidgetPendingAction[]): FlushOp[] {
  const ops: FlushOp[] = [];
  for (const a of actions) {
    if (a.kind === 'toggle' && a.taskId) {
      ops.push({
        actionId: a.actionId,
        kind: 'toggle',
        payload: { id: a.taskId, done: a.done === true },
        label: 'タスク完了（ウィジェット）',
      });
    } else if (a.kind === 'timerStart' && a.name && a.tempId) {
      ops.push({
        actionId: a.actionId,
        kind: 'recordStart',
        payload: {
          name: a.name,
          materialId: a.materialId ?? null,
          // タスク開始は教材から科目を継承する（アプリの開始経路と同じ）
          subject: '',
          tempId: a.tempId,
          startedAt: isoJstFromEpochMs(a.startedAtEpochMs ?? a.createdAtEpochMs),
          material: a.material || '',
        },
        label: 'タイマー開始（ウィジェット）',
      });
    } else if (a.kind === 'timerStop' && a.recordId) {
      ops.push({
        actionId: a.actionId,
        kind: 'recordStop',
        payload: {
          id: a.recordId,
          stoppedAt: isoJstFromEpochMs(a.stoppedAtEpochMs ?? a.createdAtEpochMs),
        },
        label: 'タイマー終了（ウィジェット）',
      });
    }
  }
  return ops;
}
