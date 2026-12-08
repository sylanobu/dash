import { DashRecord } from './api';
import { isoJstFromEpochMs } from './date';
import { runMutation } from './offlineQueue';
import {
  clearTimerSession,
  getOpenRecord,
  getTimerSession,
  setTimerSession,
  updateTimerSession,
} from './timerStore';
import {
  postTimerStartBanner,
  removeTimerStartBanner,
} from './timerStartNotify';
import {
  TimerStartInput,
  TimerSession,
  newTimerSession,
  pauseTimerSession,
  resumeTimerSession,
  withRecordId,
} from './timerSessionPlan';

export type { TimerStartInput };

/**
 * Phase 46: タイマー操作（開始・一時停止・再開・終了）の共通経路。
 *
 * - 一時停止＝現在区間の記録を閉じる、再開＝新しい記録を始める
 *   セグメントモデル。合計は区間の和で、シートには隙間つきの
 *   バーとして正直に出る。
 * - 操作は直列化し、楽観表示（セッション＋openRecord）を先に
 *   反映してから offlineQueue 経由で送信する。恒久失敗時は
 *   操作前のセッションへ戻す。
 * - オフライン時はキューが順序を保つため、一時停止→再開の
 *   連続操作でも区間が混ざらない（再開の採用は計測中記録にしか
 *   一致しないため、閉じた区間を取り違えない）。
 */

export type TimerOpStatus = 'done' | 'queued' | 'blocked' | 'failed';

export interface TimerOpResult {
  status: TimerOpStatus;
  /** 開始・再開した現在区間の記録 */
  record?: DashRecord;
  /** 一時停止・終了で閉じた区間の記録 */
  closed?: DashRecord;
  message?: string;
}

let opChain: Promise<unknown> = Promise.resolve();

function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = opChain.then(fn, fn);
  opChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function recordOf(session: TimerSession, endMs: number | null): DashRecord {
  return {
    id: session.recordId,
    name: session.name,
    start: isoJstFromEpochMs(session.segmentStartedAtMs),
    end: endMs === null ? null : isoJstFromEpochMs(endMs),
    memo: '',
    materialId: session.materialId,
    material: session.material,
    subject: session.subject,
  };
}

async function sendStart(
  session: TimerSession,
  label: string
): Promise<{ queued: boolean }> {
  const r = await runMutation<{ id: string }>(
    'recordStart',
    {
      name: session.name,
      materialId: session.materialId,
      subject: session.subject,
      tempId: session.recordId,
      startedAt: isoJstFromEpochMs(session.segmentStartedAtMs),
      material: session.material,
    },
    label
  );
  if (r.status === 'queued') return { queued: true };
  if (r.value?.id) {
    const current = getTimerSession();
    if (current) {
      updateTimerSession(
        withRecordId(current, session.recordId, r.value.id, Date.now())
      );
    }
  }
  return { queued: false };
}

async function sendStop(
  recordId: string,
  stoppedAtMs: number,
  label: string
): Promise<{ queued: boolean }> {
  const r = await runMutation(
    'recordStop',
    { id: recordId, stoppedAt: isoJstFromEpochMs(stoppedAtMs) },
    label
  );
  return { queued: r.status === 'queued' };
}

/** タイマーを開始する（セッションがある間は開始しない） */
export function startTimer(input: TimerStartInput): Promise<TimerOpResult> {
  return serialize(async () => {
    const existing = getTimerSession();
    if (existing?.state === 'running' || getOpenRecord()) {
      return { status: 'blocked', message: '計測中です。止めてから開始してください' };
    }
    if (existing?.state === 'paused') {
      const sameTask =
        input.taskId && existing.taskId && input.taskId === existing.taskId;
      const sameWork =
        existing.name === input.name &&
        (existing.materialId ?? null) === (input.materialId ?? null);
      if (sameTask || sameWork) {
        return resumeTimerInner();
      }
      return {
        status: 'blocked',
        message: '一時停止中です。再開するか終了してください',
      };
    }
    const nowMs = Date.now();
    const session = newTimerSession(input, `temp-${nowMs}`, nowMs);
    setTimerSession(session);
    try {
      const { queued } = await sendStart(session, 'タイマー開始');
      // Phase 46: 新規セッション開始のバナー（前面表示中は出ない。再開では出さない）
      postTimerStartBanner(session.name || session.material || '学習');
      return {
        status: queued ? 'queued' : 'done',
        record: recordOf(getTimerSession() ?? session, null),
      };
    } catch {
      clearTimerSession();
      return { status: 'failed', message: '開始に失敗しました' };
    }
  });
}

async function resumeTimerInner(): Promise<TimerOpResult> {
  const paused = getTimerSession();
  if (!paused || paused.state !== 'paused') {
    return { status: 'blocked', message: '一時停止中のタイマーがありません' };
  }
  const nowMs = Date.now();
  const session = resumeTimerSession(paused, `temp-${nowMs}`, nowMs);
  setTimerSession(session);
  try {
    const { queued } = await sendStart(session, 'タイマー再開');
    return {
      status: queued ? 'queued' : 'done',
      record: recordOf(getTimerSession() ?? session, null),
    };
  } catch {
    setTimerSession(paused);
    return { status: 'failed', message: '再開に失敗しました' };
  }
}

/** 一時停止中のタイマーを再開する（新しい記録区間を始める） */
export function resumeTimer(): Promise<TimerOpResult> {
  return serialize(resumeTimerInner);
}

/** 計測中タイマーを一時停止する（現在区間の記録を閉じる） */
export function pauseTimer(): Promise<TimerOpResult> {
  return serialize(async () => {
    const running = getTimerSession();
    if (!running || running.state !== 'running') {
      return { status: 'blocked', message: '計測中のタイマーがありません' };
    }
    const nowMs = Date.now();
    const paused = pauseTimerSession(running, nowMs);
    const closed = recordOf(running, nowMs);
    setTimerSession(paused);
    try {
      const { queued } = await sendStop(running.recordId, nowMs, 'タイマー一時停止');
      return { status: queued ? 'queued' : 'done', closed };
    } catch {
      setTimerSession(running);
      return { status: 'failed', message: '一時停止に失敗しました' };
    }
  });
}

/**
 * タイマーを終了する。
 * 計測中は現在区間を閉じ、一時停止中は記録操作なしでセッションだけ消す。
 */
export function stopTimer(): Promise<TimerOpResult> {
  return serialize(async () => {
    const session = getTimerSession();
    if (!session) {
      return { status: 'blocked', message: '計測中のタイマーがありません' };
    }
    if (session.state === 'paused') {
      clearTimerSession();
      removeTimerStartBanner();
      return { status: 'done' };
    }
    const nowMs = Date.now();
    const closed = recordOf(session, nowMs);
    clearTimerSession();
    try {
      const { queued } = await sendStop(session.recordId, nowMs, 'タイマー終了');
      removeTimerStartBanner();
      return { status: queued ? 'queued' : 'done', closed };
    } catch {
      setTimerSession(session);
      return { status: 'failed', message: '終了に失敗しました' };
    }
  });
}
