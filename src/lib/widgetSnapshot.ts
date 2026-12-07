import type { DashData, DashRecord } from './api';
import { todayJst } from './date';

/**
 * ウィジェットへ渡すスナップショットの純粋ロジック。
 * Swift 側 targets/widget/Snapshot.swift の DashSnapshot と形を一致させる。
 *
 * Phase 46 で version 2 へ: タスクに id / materialId / material / subject、
 * タイマーに recordId / taskId を追加（ウィジェット直接操作用）。
 * Swift 側は新フィールドを任意項目として読むため v1 スナップショットも読める。
 */

export interface WidgetTaskSnap {
  id: string;
  title: string;
  est: number;
  done: boolean;
  materialId: string | null;
  material: string;
  subject: string;
}

export type WidgetTimerSnap =
  | {
      state: 'running';
      materialName: string;
      startEpochMs: number;
      accumulatedSeconds: number;
      /** 計測中記録の ID（未送信時は temp- で始まる一時 ID） */
      recordId: string;
      /** タスクから開始したタイマーの場合のタスク ID */
      taskId?: string;
    }
  | {
      state: 'paused';
      materialName: string;
      accumulatedSeconds: number;
      recordId?: string;
      taskId?: string;
    }
  | { state: 'idle' };

export interface WidgetSnapshot {
  version: 2;
  /** JST の日付 "YYYY-MM-DD" */
  date: string;
  updatedAtEpochMs: number;
  tasks: WidgetTaskSnap[];
  remainingCount: number;
  remainingMinutes: number;
  totalMinutes: number;
  doneMinutes: number;
  timer: WidgetTimerSnap;
}

/**
 * 計測中記録からタイマー状態を作る。
 * アプリのタイマーに一時停止は無いため通常は running / idle のみ。
 * paused はネイティブ側の状態機械が対応済みで、将来の一時停止機能用。
 * taskId はタスク開始タイマーの対応付け（Live Activity の「完了」ボタン用）。
 */
export function timerSnapFromRecord(
  rec: DashRecord | null,
  taskId?: string
): WidgetTimerSnap {
  if (!rec || !rec.start) return { state: 'idle' };
  const ms = Date.parse(rec.start);
  if (Number.isNaN(ms)) return { state: 'idle' };
  return {
    state: 'running',
    materialName: rec.material || rec.name || '学習',
    startEpochMs: ms,
    accumulatedSeconds: 0,
    recordId: rec.id,
    ...(taskId ? { taskId } : {}),
  };
}

/**
 * 計測中記録がどの今日のタスクから開始されたかを引く。
 * タスク開始は name=タスク名・materialId=教材 ID で記録を作るため、
 * 両方が一致するタスクを対応付ける（フリー開始は undefined）。
 */
export function taskIdForRecord(
  data: DashData | null,
  rec: DashRecord | null
): string | undefined {
  if (!data || !rec) return undefined;
  const hit = data.todayTasks.find(
    (t) => t.title === rec.name && (t.materialId ?? null) === (rec.materialId ?? null)
  );
  return hit?.id;
}

export function buildWidgetSnapshot(
  data: DashData | null,
  rec: DashRecord | null,
  nowMs: number
): WidgetSnapshot {
  const tasks: WidgetTaskSnap[] = (data?.todayTasks ?? [])
    .slice(0, 30)
    .map((t) => ({
      id: t.id,
      title: t.title,
      est: t.est ?? 0,
      done: t.done,
      materialId: t.materialId ?? null,
      material: t.material || '',
      subject: t.subject || '',
    }));
  const remaining = tasks.filter((t) => !t.done);
  const sum = (xs: WidgetTaskSnap[]) => xs.reduce((s, t) => s + (t.est || 0), 0);
  return {
    version: 2,
    date: data?.today ?? todayJst(),
    updatedAtEpochMs: nowMs,
    tasks,
    remainingCount: remaining.length,
    remainingMinutes: sum(remaining),
    totalMinutes: sum(tasks),
    doneMinutes: sum(tasks.filter((t) => t.done)),
    timer: timerSnapFromRecord(rec, taskIdForRecord(data, rec)),
  };
}

/** スナップショットの日付が今日（JST）と違うか（ウィジェット側と同じ判定） */
export function isSnapshotStale(snapDate: string, today: string): boolean {
  return snapDate !== today;
}

/** 目安時間の表示（Swift 側 formatMinutesJa と同じ規則） */
export function formatMinutesJa(minutes: number): string {
  if (minutes <= 0) return '0分';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}分`;
  if (m === 0) return `${h}時間`;
  return `${h}時間${m}分`;
}
