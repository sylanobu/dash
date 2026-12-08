import type { DashRecord } from './api';
import { isoJstFromEpochMs } from './date';

/**
 * Phase 46: タイマーのセッション状態（一時停止対応）の純粋ロジック。
 *
 * 一時停止は「記録行を閉じる」、再開は「新しい記録行を始める」セグメント
 * モデル。1行＝実セッション区間のままなので Notion 側は汚れない。
 * セッションは区間の合計（accumulatedMs）と現在区間の開始時刻を持ち、
 * 表示経過は accumulatedMs +（計測中なら now - 区間開始）。
 */

export interface TimerSession {
  state: 'running' | 'paused';
  /** 計測中は現在区間の記録 ID、一時停止中は直近区間の記録 ID */
  recordId: string;
  /** 記録名（タスク名または自由入力） */
  name: string;
  materialId: string | null;
  material: string;
  /** 記録自身の科目（タスク開始は ""＝教材から継承） */
  subject: string;
  /** タスク開始タイマーのタスク ID */
  taskId?: string;
  /** 現在区間（停止中は直近区間）の開始時刻 epoch ms */
  segmentStartedAtMs: number;
  /** 完了済み区間の合計 ms（停止中は全体の合計） */
  accumulatedMs: number;
  /** セッション全体の開始時刻 epoch ms */
  firstStartedAtMs: number;
  /** 一時停止した時刻 epoch ms */
  pausedAtMs?: number;
  /** 状態の更新時刻 epoch ms（ウィジェット側との新旧判定用） */
  updatedAtMs: number;
}

export interface TimerStartInput {
  name: string;
  materialId?: string | null;
  material?: string;
  subject?: string;
  taskId?: string;
}

export function newTimerSession(
  input: TimerStartInput,
  tempId: string,
  nowMs: number
): TimerSession {
  return {
    state: 'running',
    recordId: tempId,
    name: input.name,
    materialId: input.materialId ?? null,
    material: input.material || '',
    subject: input.subject || '',
    ...(input.taskId ? { taskId: input.taskId } : {}),
    segmentStartedAtMs: nowMs,
    accumulatedMs: 0,
    firstStartedAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

/** 表示経過 ms（停止中は凍結） */
export function timerElapsedMs(session: TimerSession, nowMs: number): number {
  if (session.state === 'paused') return session.accumulatedMs;
  return session.accumulatedMs + Math.max(0, nowMs - session.segmentStartedAtMs);
}

/** 計測中セッションを一時停止する（現在区間を合計へ畳む） */
export function pauseTimerSession(
  session: TimerSession,
  nowMs: number
): TimerSession {
  if (session.state !== 'running') return session;
  return {
    ...session,
    state: 'paused',
    accumulatedMs: timerElapsedMs(session, nowMs),
    pausedAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

/** 一時停止中セッションを再開する（新しい区間を始める） */
export function resumeTimerSession(
  session: TimerSession,
  tempId: string,
  nowMs: number
): TimerSession {
  if (session.state !== 'paused') return session;
  const { pausedAtMs: _pausedAtMs, ...rest } = session;
  return {
    ...rest,
    state: 'running',
    recordId: tempId,
    segmentStartedAtMs: nowMs,
    updatedAtMs: nowMs,
  };
}

/** 一時 ID が実 ID に確定したときに差し替える */
export function withRecordId(
  session: TimerSession,
  fromId: string,
  toId: string,
  nowMs: number
): TimerSession {
  if (session.recordId !== fromId) return session;
  return { ...session, recordId: toId, updatedAtMs: nowMs };
}

/** セッションが記録 rec と同じ作業を指すか（名前＋教材で判定） */
export function sessionMatchesRecord(
  session: TimerSession,
  rec: DashRecord
): boolean {
  return (
    session.name === rec.name &&
    (session.materialId ?? null) === (rec.materialId ?? null)
  );
}

/**
 * サーバーの計測中記録をセッションへ取り込む。
 * - 同じ作業のセッションがあれば累計を引き継ぐ（再開区間の採用・
 *   一時 ID の実 ID 化）。
 * - 一時停止中セッションと同じ作業で、記録開始が一時停止より後なら
 *   再開区間として取り込む（ウィジェット再開の採用）。
 * - それ以外は新しいセッションとして扱う（累計 0）。
 */
export function sessionFromOpenRecord(
  session: TimerSession | null,
  rec: DashRecord,
  nowMs: number
): TimerSession {
  const startMs = rec.start ? Date.parse(rec.start) : nowMs;
  if (session && sessionMatchesRecord(session, rec)) {
    if (session.state === 'running') {
      return {
        ...session,
        recordId: rec.id,
        segmentStartedAtMs: Number.isNaN(startMs)
          ? session.segmentStartedAtMs
          : startMs,
        updatedAtMs: nowMs,
      };
    }
    // 一時停止中: 一時停止後に始まった区間なら再開として取り込む
    if (!Number.isNaN(startMs) && startMs >= (session.pausedAtMs ?? 0)) {
      const { pausedAtMs: _pausedAtMs, ...rest } = session;
      return {
        ...rest,
        state: 'running',
        recordId: rec.id,
        segmentStartedAtMs: startMs,
        updatedAtMs: nowMs,
      };
    }
  }
  return {
    state: 'running',
    recordId: rec.id,
    name: rec.name,
    materialId: rec.materialId ?? null,
    material: rec.material || '',
    subject: rec.subject || '',
    segmentStartedAtMs: Number.isNaN(startMs) ? nowMs : startMs,
    accumulatedMs: 0,
    firstStartedAtMs: Number.isNaN(startMs) ? nowMs : startMs,
    updatedAtMs: nowMs,
  };
}

/** セッションから現在区間の DashRecord 表示を作る */
export function recordFromSession(session: TimerSession): DashRecord {
  return {
    id: session.recordId,
    name: session.name,
    start: isoJstFromEpochMs(session.segmentStartedAtMs),
    end: null,
    memo: '',
    materialId: session.materialId,
    material: session.material,
    subject: session.subject,
  };
}
