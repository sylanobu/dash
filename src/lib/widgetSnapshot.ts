import type { CalEvent, DashData, DashRecord } from './api';
import { todayJst } from './date';
import { isLifeBlock, toIsoLocal } from './lifeBlocks';
import type { TimerSession } from './timerSessionPlan';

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
      /** 記録名（タスク名または自由入力） */
      name: string;
      materialId: string | null;
      material: string;
      subject: string;
      /** 現在区間の開始時刻 epoch ms */
      segmentStartedAtEpochMs: number;
      /** 完了済み区間の合計 ms */
      accumulatedMs: number;
      /** 旧フィールド（互換用。segmentStartedAtEpochMs と同じ） */
      startEpochMs: number;
      /** 旧フィールド（互換用。accumulatedMs / 1000） */
      accumulatedSeconds: number;
      /** 計測中記録の ID（未送信時は temp- で始まる一時 ID） */
      recordId: string;
      /** タスクから開始したタイマーの場合のタスク ID */
      taskId?: string;
    }
  | {
      state: 'paused';
      materialName: string;
      name: string;
      materialId: string | null;
      material: string;
      subject: string;
      segmentStartedAtEpochMs: number;
      /** 全区間の合計 ms（凍結した経過） */
      accumulatedMs: number;
      pausedAtEpochMs: number;
      startEpochMs: number;
      accumulatedSeconds: number;
      recordId: string;
      taskId?: string;
    }
  | { state: 'idle' };

export interface WidgetEventSnap {
  id: string;
  title: string;
  startISO: string;
  endISO: string;
  allDay: boolean;
  location?: string;
  calendarName: string;
}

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
  /** Phase 46: 今日の予定（生活ブロック＝計画カレンダーは除く） */
  events: WidgetEventSnap[];
  /** Phase 46: 試験カウントダウン */
  examName: string;
  examDateISO: string;
}

export const DEFAULT_EXAM_NAME = '共テ体験受験';
export const DEFAULT_EXAM_DATE = '2027-01-17';

export function normalizeExamCountdown(exam?: {
  name?: string;
  date?: string;
}): { name: string; date: string } {
  const name = exam?.name?.trim() ? exam.name.trim() : DEFAULT_EXAM_NAME;
  const date =
    exam?.date && /^\d{4}-\d{2}-\d{2}$/.test(exam.date) &&
    !Number.isNaN(Date.parse(`${exam.date}T00:00:00+09:00`))
      ? exam.date
      : DEFAULT_EXAM_DATE;
  return { name, date };
}

/**
 * 今日の予定をウィジェット用に整える（Phase 46）。
 * 生活ブロック（計画カレンダー）は除き、今日と重なる予定だけを
 * 終日→開始時刻順に並べて最大12件。
 */
export function buildEventsForWidget(
  events: CalEvent[],
  today: string
): WidgetEventSnap[] {
  const dayStart = Date.parse(`${today}T00:00:00+09:00`);
  const dayEnd = dayStart + 86400000;
  const picked = events
    .filter((ev) => !isLifeBlock(ev))
    .map((ev) => {
      const startISO = toIsoLocal(ev.start);
      let endISO = toIsoLocal(ev.end);
      const startMs = Date.parse(startISO);
      let endMs = Date.parse(endISO);
      if (Number.isNaN(startMs)) return null;
      if (Number.isNaN(endMs) || endMs <= startMs) {
        endMs = startMs + 86400000;
        endISO = toIsoLocal(new Date(endMs).toISOString().slice(0, 10));
      }
      if (!(startMs < dayEnd && endMs > dayStart)) return null;
      return {
        snap: {
          id: `${ev.href}|${ev.recId || ev.start}`,
          title: ev.title,
          startISO,
          endISO,
          allDay: ev.allDay,
          ...(ev.location ? { location: ev.location } : {}),
          calendarName: ev.calendar,
        } as WidgetEventSnap,
        startMs,
      };
    })
    .filter((x): x is { snap: WidgetEventSnap; startMs: number } => x !== null);
  picked.sort((a, b) => {
    if (a.snap.allDay !== b.snap.allDay) return a.snap.allDay ? -1 : 1;
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.snap.title.localeCompare(b.snap.title, 'ja');
  });
  return picked.slice(0, 12).map((x) => x.snap);
}

/**
 * 計測中記録からタイマー状態を作る（セッションが無い場合の経路）。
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
    name: rec.name || '学習',
    materialId: rec.materialId ?? null,
    material: rec.material || '',
    subject: rec.subject || '',
    segmentStartedAtEpochMs: ms,
    accumulatedMs: 0,
    startEpochMs: ms,
    accumulatedSeconds: 0,
    recordId: rec.id,
    ...(taskId ? { taskId } : {}),
  };
}

/** タイマーセッション（一時停止対応）からタイマー状態を作る */
export function timerSnapFromSession(
  session: TimerSession
): WidgetTimerSnap {
  const base = {
    materialName: session.material || session.name || '学習',
    name: session.name,
    materialId: session.materialId,
    material: session.material,
    subject: session.subject,
    segmentStartedAtEpochMs: session.segmentStartedAtMs,
    accumulatedMs: session.accumulatedMs,
    startEpochMs: session.segmentStartedAtMs,
    accumulatedSeconds: session.accumulatedMs / 1000,
    recordId: session.recordId,
    ...(session.taskId ? { taskId: session.taskId } : {}),
  };
  if (session.state === 'paused') {
    return {
      ...base,
      state: 'paused',
      pausedAtEpochMs: session.pausedAtMs ?? session.updatedAtMs,
    };
  }
  return { ...base, state: 'running' };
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
  nowMs: number,
  events: WidgetEventSnap[] = [],
  session: TimerSession | null = null,
  exam?: { name?: string; date?: string }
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
    timer: session
      ? timerSnapFromSession(session)
      : timerSnapFromRecord(rec, taskIdForRecord(data, rec)),
    events,
    examName: normalizeExamCountdown(exam).name,
    examDateISO: normalizeExamCountdown(exam).date,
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
