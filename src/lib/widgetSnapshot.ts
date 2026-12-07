import type { DashData, DashRecord } from './api';
import { todayJst } from './date';

/**
 * Phase 45: ウィジェットへ渡すスナップショットの純粋ロジック。
 * Swift 側 targets/widget/Snapshot.swift の DashSnapshot と形を一致させる。
 */

export interface WidgetTaskSnap {
  title: string;
  est: number;
  done: boolean;
}

export type WidgetTimerSnap =
  | {
      state: 'running';
      materialName: string;
      startEpochMs: number;
      accumulatedSeconds: number;
    }
  | { state: 'paused'; materialName: string; accumulatedSeconds: number }
  | { state: 'idle' };

export interface WidgetSnapshot {
  version: 1;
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
 */
export function timerSnapFromRecord(
  rec: DashRecord | null
): WidgetTimerSnap {
  if (!rec || !rec.start) return { state: 'idle' };
  const ms = Date.parse(rec.start);
  if (Number.isNaN(ms)) return { state: 'idle' };
  return {
    state: 'running',
    materialName: rec.material || rec.name || '学習',
    startEpochMs: ms,
    accumulatedSeconds: 0,
  };
}

export function buildWidgetSnapshot(
  data: DashData | null,
  rec: DashRecord | null,
  nowMs: number
): WidgetSnapshot {
  const tasks: WidgetTaskSnap[] = (data?.todayTasks ?? [])
    .slice(0, 30)
    .map((t) => ({ title: t.title, est: t.est ?? 0, done: t.done }));
  const remaining = tasks.filter((t) => !t.done);
  const sum = (xs: WidgetTaskSnap[]) => xs.reduce((s, t) => s + (t.est || 0), 0);
  return {
    version: 1,
    date: data?.today ?? todayJst(),
    updatedAtEpochMs: nowMs,
    tasks,
    remainingCount: remaining.length,
    remainingMinutes: sum(remaining),
    totalMinutes: sum(tasks),
    doneMinutes: sum(tasks.filter((t) => t.done)),
    timer: timerSnapFromRecord(rec),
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
