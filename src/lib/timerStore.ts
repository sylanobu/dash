import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import { DashRecord } from './api';
import {
  TimerSession,
  recordFromSession,
  sessionFromOpenRecord,
  sessionMatchesRecord,
} from './timerSessionPlan';

export type { TimerSession } from './timerSessionPlan';

/**
 * 計測中セッション（openRecord）の単一の情報源（Phase 7 バグ修正）。
 *
 * 以前はホームと課題タブがそれぞれ /api/data のコピーを保持していたため、
 * ホームで終了しても課題タブ側の古い openRecord が残り、「計測中です。
 * 止めてから開始してください」と誤判定して再開始がブロックされた。
 * 以後は全画面がこのストアを見て、開始/終了はここを即時に更新する。
 * /api/data の再取得が成功したら syncOpenRecord でサーバー真値に合わせる。
 *
 * Phase 46: 一時停止セッション（TimerSession）を併せて保持し、
 * AsyncStorage へ永続化する。一時停止中は openRecord が null でも
 * セッションが残り、サーバーに計測中記録が無いことをもって
 * 勝手に復活・消滅させない（再開区間の採用は sessionFromOpenRecord）。
 */
let openRecord: DashRecord | null = null;
let session: TimerSession | null = null;
let synced = false;
/** ローカルのタイマー操作（開始・終了・ID確定）が最後に起きた時刻 */
let lastLocalTimerChangeAtMs = 0;
const listeners = new Set<() => void>();

const SESSION_KEY = 'dash_timer_session_v1';

function emit() {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function persistSession(): void {
  if (session) {
    void AsyncStorage.setItem(SESSION_KEY, JSON.stringify(session)).catch(
      () => {}
    );
  } else {
    void AsyncStorage.removeItem(SESSION_KEY).catch(() => {});
  }
}

export function getOpenRecord(): DashRecord | null {
  return openRecord;
}

export function getTimerSession(): TimerSession | null {
  return session;
}

/** セッションを設定する（null で消去）。計測中表示も連動させる */
export function setTimerSession(next: TimerSession | null, local = false): void {
  if (local) lastLocalTimerChangeAtMs = Date.now();
  session = next;
  if (next?.state === 'running') {
    openRecord = recordFromSession(next);
  } else if (next?.state === 'paused') {
    openRecord = null;
  } else {
    openRecord = null;
  }
  persistSession();
  emit();
}

/** セッションだけを更新し、openRecord は現在区間の記録に寄せる */
export function updateTimerSession(next: TimerSession): void {
  setTimerSession(next, true);
}

export function clearTimerSession(local = false): void {
  if (local) lastLocalTimerChangeAtMs = Date.now();
  if (!session && !openRecord) return;
  session = null;
  openRecord = null;
  persistSession();
  emit();
}

/**
 * 起動時に永続化されたセッションを復元する。
 * pending（未送信のタイマー開始）があれば、それを現在区間として取り込む。
 */
export async function loadTimerSession(
  pending: DashRecord | null
): Promise<void> {
  let restored: TimerSession | null = null;
  try {
    const raw = await AsyncStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as TimerSession).recordId === 'string'
      ) {
        // 旧形式・欠けたフィールドでも表示側の前提（文字列・有限の数値）を
        // 壊さないよう正規化してから復元する
        const p = parsed as Partial<TimerSession>;
        const num = (v: unknown, fallback: number) =>
          typeof v === 'number' && Number.isFinite(v) ? v : fallback;
        const nowMs = Date.now();
        restored = {
          state: p.state === 'paused' ? 'paused' : 'running',
          recordId: p.recordId as string,
          name: typeof p.name === 'string' ? p.name : '',
          materialId: typeof p.materialId === 'string' ? p.materialId : null,
          material: typeof p.material === 'string' ? p.material : '',
          subject: typeof p.subject === 'string' ? p.subject : '',
          ...(typeof p.taskId === 'string' ? { taskId: p.taskId } : {}),
          segmentStartedAtMs: num(p.segmentStartedAtMs, nowMs),
          accumulatedMs: num(p.accumulatedMs, 0),
          firstStartedAtMs: num(p.firstStartedAtMs, num(p.segmentStartedAtMs, nowMs)),
          ...(typeof p.pausedAtMs === 'number' && Number.isFinite(p.pausedAtMs)
            ? { pausedAtMs: p.pausedAtMs }
            : {}),
          updatedAtMs: num(p.updatedAtMs, nowMs),
        };
      }
    }
  } catch {
    /* 読めなければ復元しない */
  }
  if (pending) {
    session = sessionFromOpenRecord(restored, pending, Date.now());
    openRecord = pending;
  } else if (restored) {
    if (restored.state === 'paused') {
      // 一時停止は廃止: 過去の一時停止セッションは、区間合計を引き継いで
      // 今この瞬間から計測を再開する（新しい記録区間は Gate 側で送信する）
      const nowMs = Date.now();
      session = {
        ...restored,
        state: 'running',
        recordId: `temp-legacy-${nowMs}`,
        segmentStartedAtMs: nowMs,
        updatedAtMs: nowMs,
      };
      delete (session as { pausedAtMs?: number }).pausedAtMs;
      lastLocalTimerChangeAtMs = nowMs;
      openRecord = recordFromSession(session);
    } else {
      session = restored;
      openRecord = restored.state === 'running' ? recordFromSession(restored) : null;
    }
  }
  if (session) persistSession();
  emit();
}

/**
 * /api/data の取得結果でストアをサーバー真値に同期する。
 * 取得開始（fetchStartedAtMs）より後にローカルで開始したタイマーは、
 * 古い取得結果（openRecord なし）で消さない。消さなかった場合は true を
 * 返し、呼び出し側が少し置いて取り直す。
 */
export function syncOpenRecord(
  rec: DashRecord | null,
  fetchStartedAtMs?: number
): boolean {
  synced = true;
  // ローカル操作（開始・終了）の方が取得開始より新しい場合は、
  // 取得結果で計測状態を巻き戻さない（終了直後の復活・開始直後の消滅防止）。
  // 呼び出し側は true を受けて少し置いて取り直す。
  if (
    fetchStartedAtMs != null &&
    lastLocalTimerChangeAtMs >= fetchStartedAtMs &&
    lastLocalTimerChangeAtMs > 0
  ) {
    emit();
    return true;
  }
  if (rec) {
    openRecord = rec;
    session = sessionFromOpenRecord(session, rec, Date.now());
    persistSession();
    emit();
    return false;
  }
  if (session?.state === 'running') {
    const keepLocal =
      session.recordId.startsWith('temp-') ||
      (fetchStartedAtMs != null
        ? lastLocalTimerChangeAtMs >= fetchStartedAtMs
        : Date.now() - lastLocalTimerChangeAtMs < 15000);
    if (keepLocal) {
      if (!openRecord) openRecord = recordFromSession(session);
      emit();
      return true;
    }
    // 実 ID の区間がサーバーに無い場合は外で止められたものとして消す
    session = null;
    persistSession();
  }
  openRecord = null;
  emit();
  return false;
}

/** 楽観表示用: 開始/終了のローカル変更を即時に反映する */
export function setOpenRecordLocal(rec: DashRecord | null) {
  if (rec) {
    openRecord = rec;
    if (session && session.recordId === rec.id) {
      // 計測中記録の編集（名前・開始時刻の変更）をセッションへ反映する
      const startMs = rec.start ? Date.parse(rec.start) : NaN;
      session = {
        ...session,
        name: typeof rec.name === 'string' ? rec.name : '',
        materialId: rec.materialId ?? null,
        material: rec.material || '',
        subject: rec.subject || '',
        segmentStartedAtMs: Number.isNaN(startMs)
          ? session.segmentStartedAtMs
          : startMs,
        updatedAtMs: Date.now(),
      };
    } else if (session && sessionMatchesRecord(session, rec)) {
      session = sessionFromOpenRecord(session, rec, Date.now());
    } else if (!session) {
      session = sessionFromOpenRecord(null, rec, Date.now());
    }
    persistSession();
  } else {
    openRecord = null;
    // セッションの生死は pause/stop 側が決める。ここでは触らない。
  }
  emit();
}

export function useOpenRecord(): DashRecord | null {
  return useSyncExternalStore(
    subscribe,
    () => openRecord,
    () => openRecord
  );
}

export function useTimerSession(): TimerSession | null {
  return useSyncExternalStore(
    subscribe,
    () => session,
    () => session
  );
}

/** Phase 45: ウィジェット同期などが計測中記録の変化を購読するための窓口 */
export function subscribeOpenRecord(cb: () => void): () => void {
  return subscribe(cb);
}

/** 初回同期が済んでいるか（未同期の間は画面側の data.openRecord を使う） */
export function useTimerSynced(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => synced,
    () => synced
  );
}
