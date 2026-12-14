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
/**
 * ローカル（アプリ／ウィジェット／LA）で終了済みの記録IDと終了時刻。
 * サーバーの停止が未着の再取得結果（openRecord 計測中）や、古い
 * スナップショットの取り込みで計測表示が復活しないための門番。
 * サーバー真値が停止に追いつけば自然に不要になるため30分で失効する。
 */
const stoppedRecords = new Map<string, number>();
const STOPPED_TTL_MS = 30 * 60 * 1000;
const listeners = new Set<() => void>();

export function getLastLocalTimerChangeAtMs(): number {
  return lastLocalTimerChangeAtMs;
}

export function noteRecordStopped(recordId: string | null | undefined, atMs: number): void {
  if (!recordId) return;
  stoppedRecords.set(recordId, atMs);
  for (const [id, at] of stoppedRecords) {
    if (atMs - at > STOPPED_TTL_MS) stoppedRecords.delete(id);
  }
}

/** 終了済み門番から外す（編集で終了時刻を空に戻して再開した場合） */
export function forgetRecordStopped(recordId: string | null | undefined): void {
  if (!recordId) return;
  stoppedRecords.delete(recordId);
}

export function isRecordStopped(recordId: string | null | undefined): boolean {
  if (!recordId) return false;
  const at = stoppedRecords.get(recordId);
  if (at == null) return false;
  if (Date.now() - at > STOPPED_TTL_MS) {
    stoppedRecords.delete(recordId);
    return false;
  }
  return true;
}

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

/** updatedAtMs 以外が同じセッションか（無意味な再描画・同期ループ防止） */
function sameSessionContent(
  a: TimerSession | null,
  b: TimerSession | null
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.state === b.state &&
    a.recordId === b.recordId &&
    a.name === b.name &&
    a.materialId === b.materialId &&
    a.material === b.material &&
    a.subject === b.subject &&
    (a.taskId ?? null) === (b.taskId ?? null) &&
    a.segmentStartedAtMs === b.segmentStartedAtMs &&
    a.accumulatedMs === b.accumulatedMs &&
    a.firstStartedAtMs === b.firstStartedAtMs &&
    (a.pausedAtMs ?? null) === (b.pausedAtMs ?? null)
  );
}

/** セッションを設定する（null で消去）。計測中表示も連動させる */
export function setTimerSession(next: TimerSession | null, local = false): void {
  if (local) lastLocalTimerChangeAtMs = Date.now();
  // ローカルで終了済みの記録を、古い取得結果・スナップショット取り込みで
  // 復活させない（ローカル開始は新しい一時IDのため影響しない）
  if (!local && next?.state === 'running' && isRecordStopped(next.recordId)) {
    return;
  }
  // 内容が同じ（updatedAtMs だけ進んだ）場合は emit しない。
  // スナップショット適用→再書き込み→再適用の同期ループを断つため。
  if (next && session && sameSessionContent(session, next)) {
    session = { ...session, updatedAtMs: next.updatedAtMs };
    return;
  }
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

/**
 * 記録の削除・編集終了で計測を止める（2026-12-14 本人報告
 * 「記録欄から進行中の記録削除しても全然とまらない」）。
 * 対象記録が現在のセッション／計測中記録と同一作業なら、セッションと
 * 計測中表示を消し、終了済み門番へ入れて再取得・スナップショット
 * 取り込みで復活しないようにする。止めたら true。
 * 一時IDセッションと実ID記録の食い違いは名前＋教材で照合する。
 */
export function clearTimerForRecord(rec: DashRecord): boolean {
  // 一時IDセッションとの照合は名前＋教材に加え区間開始の近さも要る。
  // 同じタスクの過去区間（閉じ済み）を消しただけで現在の計測を
  // 止めてしまわないため。
  const recStartMs = rec.start ? Date.parse(rec.start) : NaN;
  const tempMatch =
    session != null &&
    typeof session.recordId === 'string' &&
    session.recordId.startsWith('temp-') &&
    sessionMatchesRecord(session, rec) &&
    !Number.isNaN(recStartMs) &&
    Math.abs(session.segmentStartedAtMs - recStartMs) < 5 * 60000;
  const matches =
    (session != null && session.recordId === rec.id) ||
    tempMatch ||
    (openRecord != null && openRecord.id === rec.id);
  if (!matches) return false;
  const nowMs = Date.now();
  lastLocalTimerChangeAtMs = nowMs;
  noteRecordStopped(rec.id, nowMs);
  noteRecordStopped(session?.recordId, nowMs);
  noteRecordStopped(openRecord?.id, nowMs);
  session = null;
  openRecord = null;
  persistSession();
  emit();
  return true;
}

export function clearTimerSession(local = false): void {
  if (local) {
    lastLocalTimerChangeAtMs = Date.now();
    noteRecordStopped(session?.recordId ?? openRecord?.id, lastLocalTimerChangeAtMs);
  }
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
  // ローカルで終了済みの記録は、サーバーの停止が未着の取得結果でも
  // 復活させない（ウィジェット/LA停止直後の再取得など）。停止が
  // サーバーへ届けば次の取得で openRecord が消えるため、取り直しを促す。
  if (rec && isRecordStopped(rec.id)) {
    // セッションが一時IDのままの場合も同一記録として消す。実ID完全一致
    // だけでは、ウィジェット開始（temp）直後の停止が実IDの再取得で
    // 復活する（スナップショット取り込みが日付跨ぎ等で効かない経路）。
    if (
      session &&
      (session.recordId === rec.id ||
        isRecordStopped(session.recordId) ||
        (typeof session.recordId === 'string' &&
          session.recordId.startsWith('temp-') &&
          sessionMatchesRecord(session, rec)))
    ) {
      session = null;
      persistSession();
    }
    openRecord = null;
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
      (typeof session.recordId === 'string' &&
        session.recordId.startsWith('temp-')) ||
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
