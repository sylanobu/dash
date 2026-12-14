import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import * as api from './api';
import { DashRecord } from './api';
import {
  CalPendingRequest,
  getCalData,
  refreshCalWeek,
  registerCalPending,
  unregisterCalPendingMatching,
} from './calStore';
import { mondayOf } from './date';
import { forgetRecordStopped, noteRecordStopped } from './timerStore';

/**
 * Phase 44: オフライン書き込みキュー。
 *
 * - すべての書き込みは runMutation を通し、キューへ入れてから FIFO で
 *   送信する（順序保証のため直接送信はしない）。オンライン時は即時送信
 *   され、呼び出し側は従来どおり結果を受け取る。
 * - ネットワーク断・5xx・429 は「後で再送」としてキューに残し、楽観表示は
 *   維持する（ロールバックしない）。4xx（401 含む）は恒久失敗として
 *   呼び出し側へ throw し、従来どおりロールバック＋エラー表示になる。
 * - キューは AsyncStorage に永続化され、再起動後も残る。送信は
 *   フォアグラウンド復帰・再同期・定期リトライで駆動する（resync.ts）。
 * - タイマー開始/終了は実時刻を保持する: 開始は送信時に実開始時刻へ
 *   recordUpdate で直し、終了も実終了時刻へ直す。一時ID→実ID の対応は
 *   idMap に永続化し、後続の編集・削除・終了が解決できるようにする。
 */

export type MutationKind =
  | 'toggle'
  | 'recordStart'
  | 'recordStop'
  | 'recordUpdate'
  | 'recordDelete'
  | 'taskSetDate'
  | 'taskDelete'
  | 'kadaiAdd'
  | 'freetaskAdd'
  | 'calendarAdd'
  | 'calendarUpdate'
  | 'calendarDelete'
  | 'calendarCopy'
  | 'sheetWeek'
  | 'sheetMemo'
  | 'monthlyRow'
  | 'monthlyGoal';

export interface QueuedMutation {
  id: string;
  kind: MutationKind;
  payload: Record<string, unknown>;
  /** 設定画面の未送信一覧に出す短い説明 */
  label: string;
  enqueuedAt: number;
  attempts: number;
  /** 直近の送信試行時刻（自動リトライの間隔判定用） */
  lastAttemptAt?: number;
  status: 'pending' | 'failed';
  lastError?: string;
  /** 恒久失敗時の HTTP ステータス（呼び出し側の 401 判定などを保つ） */
  lastStatus?: number;
}

const QUEUE_KEY = 'dash_offline_queue_v1';
const IDMAP_KEY = 'dash_offline_idmap_v1';

let items: QueuedMutation[] = [];
let idMap: Record<string, string> = {};
let loaded: Promise<void> | null = null;
let seq = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useOfflineQueue(): QueuedMutation[] {
  return useSyncExternalStore(subscribe, () => items);
}

export function getQueueItems(): QueuedMutation[] {
  return items;
}

function persist(): void {
  void AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(items)).catch(() => {});
  void AsyncStorage.setItem(IDMAP_KEY, JSON.stringify(idMap)).catch(() => {});
}

export function loadQueue(): Promise<void> {
  if (loaded) return loaded;
  loaded = (async () => {
    try {
      const [q, m] = await Promise.all([
        AsyncStorage.getItem(QUEUE_KEY),
        AsyncStorage.getItem(IDMAP_KEY),
      ]);
      if (q) {
        const parsed: unknown = JSON.parse(q);
        if (Array.isArray(parsed)) {
          items = parsed.filter(
            (x): x is QueuedMutation =>
              !!x && typeof x === 'object' && typeof x.id === 'string'
          );
        }
      }
      // 起動時は新しい試行機会として扱う: 再送で直る見込みのある失敗は
      // 自動で送信対象へ戻し、試行回数もリセットする（旧バージョンで
      // 滞留したキューが手動操作なしで解消されるように）
      let revived = false;
      items = items.map((i) => {
        if (i.status === 'failed' && isAutoRetryableFailed(i)) {
          revived = true;
          return { ...i, status: 'pending' as const, attempts: 0 };
        }
        if (i.status === 'pending' && i.attempts > 0) {
          revived = true;
          return { ...i, attempts: 0 };
        }
        return i;
      });
      if (revived) persist();
      if (m) {
        const parsed: unknown = JSON.parse(m);
        if (parsed && typeof parsed === 'object') {
          idMap = parsed as Record<string, string>;
        }
      }
    } catch {
      /* 読めなければ空から始める */
    }
    emit();
  })();
  return loaded;
}

function resolveId(id: string): string {
  return idMap[id] || id;
}

/** 一時ID→実IDの解決（終了済み記録の照合など、外部の門番用） */
export function resolveRecordId(id: string): string {
  return resolveId(id);
}

function setIdMap(tempId: string, realId: string): void {
  idMap = { ...idMap, [tempId]: realId };
  // 肥大化防止: 直近50件だけ残す
  const keys = Object.keys(idMap);
  if (keys.length > 50) {
    for (const k of keys.slice(0, keys.length - 50)) delete idMap[k];
  }
  persist();
}

// ---------- エラー分類 ----------

/** 再送可能な失敗でも、これだけ続いたら恒久失敗として次へ進む上限 */
export const MAX_QUEUE_ATTEMPTS = 5;

/**
 * 失敗として確定した項目のうち、時間をおけば直る見込みがあり
 * 自動で再送対象へ戻してよいものか。
 * 通信断（ステータスなし）・5xx・429・401（再ログイン後）は自動復活し、
 * それ以外の 4xx は本人の判断（破棄/再送）を待つ。
 */
export function isAutoRetryableFailed(item: QueuedMutation): boolean {
  if (item.status !== 'failed') return false;
  const s = item.lastStatus;
  return s == null || s >= 500 || s === 429 || s === 401;
}

/** 自動復活対象の失敗項目を送信対象へ戻す。戻したら true */
export function reviveAutoRetryable(): boolean {
  let changed = false;
  items = items.map((i) => {
    if (isAutoRetryableFailed(i)) {
      changed = true;
      return { ...i, status: 'pending' as const, attempts: 0 };
    }
    return i;
  });
  if (changed) {
    persist();
    emit();
  }
  return changed;
}

/**
 * 自動送信を今すぐ試みるべきか判定する（定期タイマー/復帰時用）。
 * - 送信対象が無ければ、自動復活対象を戻して試みる
 * - 直近の試行から間隔（試行回数に応じたバックオフ）が
 *   空いていなければ待つ。force のときは間隔を無視する
 */
export function prepareAutoRetry(force = false): boolean {
  const head = items.find((i) => i.status === 'pending');
  // 失敗として確定した分の自動復活は起動時・フォアグラウンド復帰時だけ
  // （定期タイマーで無限に再送し続けないため）
  if (!head) return force ? reviveAutoRetryable() : false;
  if (force || head.attempts === 0 || head.lastAttemptAt == null) return true;
  const delay = Math.min(300000, 15000 * 2 ** head.attempts);
  return Date.now() - head.lastAttemptAt >= delay;
}

/**
 * 後で再送すれば直る見込みのある失敗か（ネットワーク断・5xx・429）。
 * ApiError でない例外はネットワーク断の可能性を残して再送対象にするが、
 * 試行回数の上限（MAX_QUEUE_ATTEMPTS）で恒久失敗に切り替わり、
 * 先頭の1件がキュー全体を塞ぎ続けることはない。
 */
export function isQueueableError(e: unknown): boolean {
  if (e instanceof api.ApiError) {
    return e.status >= 500 || e.status === 429;
  }
  return true;
}

export type QueuedReasonKind = 'network' | 'server' | 'blocked';

export interface QueuedReason {
  kind: QueuedReasonKind;
  /** 表示用の補足（HTTP ステータス等） */
  detail?: string;
}

/**
 * キューに残ったときの表示文。実態に合わせ、
 * 「オフライン」系の文言は本当に通信できないときだけ出す。
 */
export function queuedMessage(reason: QueuedReason | undefined): string {
  const r: QueuedReason = reason ?? { kind: 'network' };
  switch (r.kind) {
    case 'network':
      return '通信できないため、接続が戻ったら自動で送信します';
    case 'server':
      return `サーバーエラーのため、自動で再送します（${r.detail || 'サーバーエラー'}）`;
    case 'blocked':
      return '先の変更を送信中です。終わり次第、自動で送信します';
  }
}

/** キューに残った理由を、直近の失敗内容から分類する */
function queuedReasonOf(item: QueuedMutation): QueuedReason {
  if (item.attempts === 0) {
    // 自分はまだ試行されておらず、先行項目に塞がれている
    return { kind: 'blocked' };
  }
  if (item.lastStatus != null) {
    return { kind: 'server', detail: `HTTP ${item.lastStatus}` };
  }
  return { kind: 'network' };
}

function isNotFound(e: unknown): boolean {
  return e instanceof api.ApiError && e.status === 404;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------- 実行器（キュー再送時も同じ経路を通る） ----------

type Executor = (payload: Record<string, unknown>) => Promise<unknown>;

const executors: Record<MutationKind, Executor> = {
  toggle: (p) => api.toggleTask(resolveId(p.id as string), p.done as boolean),
  recordStart: async (p) => {
    const tempId = p.tempId as string;
    const startedAt = p.startedAt as string;
    const data = await api.fetchData().catch(() => null);
    // ウィジェット側で開始→停止まで済んだ記録が残っている場合、その
    // 開始アクションがキューに残って再送されると、開いた複製記録を
    // 新規作成してしまう（2026-12-14 本人報告）。同名・ほぼ同じ
    // 開始時刻の閉じ済み記録があれば採用し、新規作成しない。
    const closedDup = data?.todayRecords.find(
      (r) =>
        r.end &&
        r.name === p.name &&
        !!r.start &&
        Math.abs(Date.parse(r.start) - Date.parse(startedAt)) <= 90000 &&
        // 前区間の終了より後に始めた再開始は正当な新規開始。
        // 採用して潰すと計測中記録がサーバーに無くなり、停止時に
        // 前区間の終了時刻を書き換えてしまう。
        Date.parse(startedAt) < Date.parse(r.end)
    );
    if (closedDup) {
      setIdMap(tempId, closedDup.id);
      return { id: closedDup.id };
    }
    const open = data?.openRecord;
    if (open) {
      const sameStart =
        !!open.start &&
        Math.abs(Date.parse(open.start) - Date.parse(startedAt)) < 5 * 60000;
      if (open.name === p.name && sameStart) {
        // 応答だけ失われて実は開始済みだったケース: 既存を採用する
        setIdMap(tempId, open.id);
        return { id: open.id };
      }
      throw new api.ApiError(409, '別の記録が計測中です');
    }
    const res = await api.recordStart(
      p.name as string,
      (p.materialId as string | null) ?? null,
      (p.subject as string) || undefined,
      p.taskId ? resolveId(p.taskId as string) : undefined
    );
    const id = (res as { id?: string })?.id;
    if (!id) throw new Error('recordStart: id が返りませんでした');
    setIdMap(tempId, id);
    // サーバーは受信時刻で開始を作るため、実際の開始時刻へ直す
    await api
      .recordUpdate({
        id,
        name: p.name as string,
        start: startedAt.slice(0, 16),
        end: '',
        memo: '',
        subject: (p.subject as string) || undefined,
      })
      .catch(() => {});
    return { id };
  },
  recordStop: async (p) => {
    const id = resolveId(p.id as string);
    const stoppedAt = p.stoppedAt as string | undefined;
    const fixEnd = async () => {
      if (!stoppedAt) return;
      const d = await api.fetchData().catch(() => null);
      const rec = d?.todayRecords.find((r) => r.id === id);
      if (!rec || !rec.end) return;
      if (Math.abs(Date.parse(rec.end) - Date.parse(stoppedAt)) <= 60000) return;
      await api
        .recordUpdate({
          id,
          name: rec.name,
          start: rec.start ? rec.start.slice(0, 16) : '',
          end: stoppedAt.slice(0, 16),
          memo: rec.memo,
          subject: rec.subject || undefined,
        })
        .catch(() => {});
    };
    const data = await api.fetchData().catch(() => null);
    if (data && data.openRecord?.id !== id) {
      // 既に止まっている（応答喪失・開始失敗など）: 終了時刻だけ合わせる
      await fixEnd();
      return;
    }
    await api.recordStop(id);
    await fixEnd();
  },
  recordUpdate: (p) =>
    api.recordUpdate({
      ...(p as unknown as Parameters<typeof api.recordUpdate>[0]),
      id: resolveId(p.id as string),
    }),
  recordDelete: async (p) => {
    try {
      await api.recordDelete(resolveId(p.id as string));
    } catch (e) {
      if (!isNotFound(e)) throw e;
    }
  },
  taskSetDate: (p) => api.taskSetDate(resolveId(p.id as string), p.date as string),
  taskDelete: async (p) => {
    try {
      await api.taskDelete(resolveId(p.id as string), p.undo as boolean | undefined);
    } catch (e) {
      if (!isNotFound(e) || p.undo) throw e;
    }
  },
  kadaiAdd: async (p) => {
    const { tempId, ...body } = p;
    // tempId を冪等キーとして送り、応答喪失後の再送で複製しない。
    // 実IDを idMap に登録し、追加直後のチェック・削除・移動が解決できる
    const res = await api.kadaiAdd({
      ...body,
      idempotencyKey: typeof tempId === 'string' ? tempId : undefined,
    } as Parameters<typeof api.kadaiAdd>[0]);
    if (typeof tempId === 'string' && res?.id) setIdMap(tempId, res.id);
    return res;
  },
  freetaskAdd: async (p) => {
    const { tempId, ...body } = p;
    const res = await api.freetaskAdd({
      ...body,
      idempotencyKey: typeof tempId === 'string' ? tempId : undefined,
    } as Parameters<typeof api.freetaskAdd>[0]);
    if (typeof tempId === 'string' && res?.id) setIdMap(tempId, res.id);
    return res;
  },
  calendarAdd: (p) => api.calendarAdd(p.payload),
  calendarUpdate: (p) => api.updateEvent(p.payload),
  calendarDelete: (p) =>
    api.calendarDelete(p.body as Parameters<typeof api.calendarDelete>[0]),
  calendarCopy: (p) => api.calendarCopy(p.href as string),
  sheetWeek: (p) => api.saveSheetWeek(p as Parameters<typeof api.saveSheetWeek>[0]),
  sheetMemo: (p) => api.saveSheetMemo(p as Parameters<typeof api.saveSheetMemo>[0]),
  monthlyRow: (p) =>
    api.saveMonthlyRow(p as Parameters<typeof api.saveMonthlyRow>[0]),
  monthlyGoal: (p) =>
    api.saveMonthlyGoal(p as Parameters<typeof api.saveMonthlyGoal>[0]),
};

// ---------- カレンダー系の台帳再登録・整合取得 ----------

const CALENDAR_KINDS: MutationKind[] = [
  'calendarAdd',
  'calendarUpdate',
  'calendarDelete',
  'calendarCopy',
];

function calPendingRequestOf(item: QueuedMutation): CalPendingRequest | null {
  const p = item.payload;
  switch (item.kind) {
    case 'calendarAdd':
      return { kind: 'add', local: p.localEvents as never };
    case 'calendarUpdate':
      return {
        kind: 'edit',
        ev: p.ev as never,
        local: p.localEvents as never,
        scope: p.scope as never,
      };
    case 'calendarDelete':
      return { kind: 'delete', ev: p.ev as never, scope: p.scope as never };
    case 'calendarCopy':
      return { kind: 'copy', ev: p.ev as never, local: p.localEvents as never };
    default:
      return null;
  }
}

function reregisterCalPending(item: QueuedMutation): void {
  const req = calPendingRequestOf(item);
  if (req) registerCalPending(req, getCalData()?.events);
}

/**
 * カレンダー操作の恒久失敗・破棄時: 台帳を外して対象週を取り直す。
 * 外さないと、呼び出し側のロールバックを台帳が打ち消し、失敗した
 * 編集・削除・追加が表示に残り続ける。
 */
function clearCalPendingForItem(item: QueuedMutation): void {
  const req = calPendingRequestOf(item);
  if (!req) return;
  unregisterCalPendingMatching(req);
  scheduleCalRefresh(item);
}

function scheduleCalRefresh(item: QueuedMutation): void {
  const p = item.payload;
  const date =
    (p.date as string) ||
    ((p.payload as { start?: string } | undefined)?.start || '').slice(0, 10) ||
    ((p.ev as { start?: string } | undefined)?.start || '').slice(0, 10);
  if (!date) return;
  const monday = mondayOf(date);
  void refreshCalWeek(monday);
  setTimeout(() => void refreshCalWeek(monday), 4000);
  setTimeout(() => void refreshCalWeek(monday), 10000);
}

// ---------- キュー操作 ----------

// ---------- 即時描画の競合対策 ----------
// ローカル操作（楽観更新）が起きた時刻。再取得結果がこの時刻より
// 古い取得開始のものなら、取得結果へ保留操作を重ねて巻き戻しを防ぐ。
let lastMutationAtMs = 0;

export function getLastMutationAtMs(): number {
  return lastMutationAtMs;
}

// 送信完了直後のタスク操作。取得開始が操作完了より前だと、サーバー結果に
// 操作が含まれず、保留が消えた直後の再取得でチェックが巻き戻ってしまう。
// 完了した操作を短時間だけ保持し、取得結果へ重ねて巻き戻しを防ぐ
// （サーバー側に反映済みなら同値で無害。恒久失敗時は記録しない）。
const RECENT_TASK_OP_TTL_MS = 60_000;
interface RecentTaskOp {
  done?: boolean;
  date?: string;
  deleted?: boolean;
  atMs: number;
}
const recentTaskOps = new Map<string, RecentTaskOp>();

// 記録操作（停止・削除・編集）の完了直後も同じ理由で重ねる。
// 取得開始が完了前だと、止めた記録が計測中に戻ったり、消した記録が
// 復活したり、編集が巻き戻って見える（ちらつき）。
interface RecentRecordOp {
  end?: string;
  deleted?: boolean;
  name?: string;
  start?: string;
  memo?: string;
  atMs: number;
}
const recentRecordOps = new Map<string, RecentRecordOp>();

// 追加（課題／フリータスク）の完了直後。取得開始が完了前だと
// 追加したタスクが一覧から消えて見えるため、一時タスクを重ねる。
interface RecentAdd {
  kind: 'kadai' | 'tasks';
  task: api.DashTask;
  atMs: number;
}
const recentAdds: RecentAdd[] = [];

function tempTaskFromAdd(
  kind: 'kadai' | 'tasks',
  payload: Record<string, unknown>
): api.DashTask | null {
  const tempId = typeof payload.tempId === 'string' ? payload.tempId : '';
  if (!tempId) return null;
  const est = Number(payload.est);
  return {
    id: tempId,
    title: String(payload.title ?? ''),
    done: false,
    due: kind === 'kadai' ? String(payload.due ?? '') || null : null,
    date: String(payload.date ?? '') || null,
    subject: '',
    material: '',
    materialId: null,
    parentId: null,
    parent: '',
    est: Number.isFinite(est) && est > 0 ? est : null,
    created: '',
    hasChildren: false,
    ...(kind === 'tasks' ? { free: true } : {}),
  } as api.DashTask;
}

function noteTaskOpDone(item: QueuedMutation): void {
  const now = Date.now();
  if (item.kind === 'kadaiAdd' || item.kind === 'freetaskAdd') {
    const kind = item.kind === 'kadaiAdd' ? 'kadai' : 'tasks';
    const task = tempTaskFromAdd(kind, item.payload);
    if (task) recentAdds.push({ kind, task, atMs: now });
    return;
  }
  const rawId = String(item.payload.id ?? '');
  if (!rawId) return;
  if (
    item.kind === 'recordStop' ||
    item.kind === 'recordDelete' ||
    item.kind === 'recordUpdate'
  ) {
    const id = resolveId(rawId);
    const prev = recentRecordOps.get(id);
    const next: RecentRecordOp = { ...prev, atMs: now };
    if (item.kind === 'recordStop') {
      if (typeof item.payload.stoppedAt === 'string') {
        next.end = item.payload.stoppedAt;
      }
    } else if (item.kind === 'recordDelete') {
      next.deleted = true;
    } else {
      if (typeof item.payload.name === 'string') next.name = item.payload.name;
      if (typeof item.payload.start === 'string' && item.payload.start) {
        next.start = item.payload.start;
      }
      if (typeof item.payload.end === 'string') {
        next.end = item.payload.end || undefined;
      }
      if (typeof item.payload.memo === 'string') next.memo = item.payload.memo;
    }
    recentRecordOps.set(id, next);
    return;
  }
  // 同一タスクへの複数操作（チェック＋日付変更など）は上書きせず併合する。
  // 上書きすると先の操作の門番が消えて巻き戻る。
  const prev = recentTaskOps.get(rawId);
  if (item.kind === 'toggle') {
    recentTaskOps.set(rawId, { ...prev, done: !!item.payload.done, atMs: now });
  } else if (item.kind === 'taskSetDate') {
    recentTaskOps.set(rawId, {
      ...prev,
      date: String(item.payload.date ?? ''),
      atMs: now,
    });
  } else if (item.kind === 'taskDelete') {
    // undo（復元）は削除ではない。門番に削除として残すと復元した
    // タスクが60秒消えて見える。
    recentTaskOps.set(rawId, {
      ...prev,
      deleted: !item.payload.undo,
      atMs: now,
    });
  }
}

function clearTaskOp(item: QueuedMutation): void {
  const id = String(item.payload.id ?? '');
  if (!id) return;
  recentTaskOps.delete(id);
  recentRecordOps.delete(resolveId(id));
}

function enqueue(
  kind: MutationKind,
  payload: Record<string, unknown>,
  label: string
): QueuedMutation {
  lastMutationAtMs = Date.now();
  // 同一対象の上書きで足りるものは既存項目を更新して順序を保つ
  const coalesceKey = (it: QueuedMutation): string | null => {
    if (it.kind !== kind) return null;
    if (kind === 'toggle' || kind === 'taskSetDate' || kind === 'recordUpdate') {
      return String(it.payload.id);
    }
    return null;
  };
  const key =
    kind === 'toggle' || kind === 'taskSetDate' || kind === 'recordUpdate'
      ? String(payload.id)
      : null;
  if (key) {
    // 送信中の項目へは合流しない。送信中に payload を差し替えると、
    // 完了時に項目ごと消えて新しい操作がサーバーへ届かず、門番の
    // 期限切れ後に巻き戻る（連打時の不安定さ）。
    const existing = items.find(
      (it) =>
        it.status === 'pending' &&
        it.id !== sendingItemId &&
        coalesceKey(it) === key
    );
    if (existing) {
      existing.payload = payload;
      existing.label = label;
      // 新しい操作として試行回数を数え直す（引き継ぐと1回の失敗で
      // 恒久失敗になり、オフラインの楽観表示が巻き戻る）
      existing.attempts = 0;
      existing.lastAttemptAt = undefined;
      persist();
      emit();
      return existing;
    }
  }
  const item: QueuedMutation = {
    id: `q-${Date.now()}-${++seq}`,
    kind,
    payload,
    label,
    enqueuedAt: Date.now(),
    attempts: 0,
    status: 'pending',
  };
  items = [...items, item];
  persist();
  emit();
  return item;
}

export interface FlushResult {
  processed: number;
  failed: number;
  remaining: number;
  results: Map<string, unknown>;
}

let flushing: Promise<FlushResult> | null = null;
/** 現在送信中の項目ID（合流禁止判定用） */
let sendingItemId: string | null = null;

/** キューを先頭から送信する。再送可能な失敗で止まり、恒久失敗は failed にして次へ進む */
export function flushQueue(): Promise<FlushResult> {
  if (flushing) return flushing;
  const run = (async (): Promise<FlushResult> => {
    await loadQueue();
    const results = new Map<string, unknown>();
    let processed = 0;
    let failed = 0;
    for (;;) {
      const item = items.find((i) => i.status === 'pending');
      if (!item) break;
      try {
        if (CALENDAR_KINDS.includes(item.kind)) reregisterCalPending(item);
        sendingItemId = item.id;
        const value = await executors[item.kind](item.payload).finally(() => {
          if (sendingItemId === item.id) sendingItemId = null;
        });
        results.set(item.id, value);
        noteTaskOpDone(item);
        items = items.filter((i) => i.id !== item.id);
        processed++;
        if (CALENDAR_KINDS.includes(item.kind)) scheduleCalRefresh(item);
        persist();
        emit();
      } catch (e) {
        item.attempts++;
        item.lastAttemptAt = Date.now();
        item.lastError = errorMessage(e);
        item.lastStatus = e instanceof api.ApiError ? e.status : undefined;
        if (isQueueableError(e) && item.attempts < MAX_QUEUE_ATTEMPTS) {
          // 一時的な失敗として順序を守って止まる（次の flush で再送）
          persist();
          emit();
          break;
        }
        // 恒久失敗、または再送可能な失敗が上限まで続いた場合:
        // 失敗として確定し、後続を塞がないよう次へ進む
        item.status = 'failed';
        clearTaskOp(item);
        if (CALENDAR_KINDS.includes(item.kind)) clearCalPendingForItem(item);
        failed++;
        persist();
        emit();
      }
    }
    return {
      processed,
      failed,
      remaining: items.filter((i) => i.status === 'pending').length,
      results,
    };
  })();
  flushing = run.finally(() => {
    flushing = null;
  });
  return flushing;
}

/**
 * 保留中のローカル操作を取得結果へ重ねる（即時描画の巻き戻し防止）。
 * 取得開始後に行われた操作はサーバー結果に含まれないことがあるため、
 * 表示前に保留分を適用して楽観表示を維持する。追加系は取得結果に
 * まだ現れないため対象外（送信完了後の再取得で現れる。楽観表示は
 * 画面側のローカル追加が担い、ここでは消さないよう再取得側で守る）。
 */
/**
 * 保留中・完了直後の追加タスクを取得結果へ重ねる。
 * 取得開始が追加完了前だと結果に含まれず、追加したタスクが
 * 一覧から消えて見えるため。完了直後分は、サーバー結果に
 * 同名・同日付の実タスクが現れていれば重ねない（二重表示防止）。
 */
function overlayAdds<T extends api.DashTask>(
  tasks: T[],
  kind: 'kadai' | 'tasks'
): T[] {
  const now = Date.now();
  let out = tasks;
  const hasTemp = (id: string) => out.some((t) => t.id === id);
  const hasRealTwin = (task: api.DashTask) =>
    out.some(
      (t) =>
        t.id !== task.id &&
        t.title === task.title &&
        (t.date || '').slice(0, 10) === (task.date || '').slice(0, 10) &&
        (t.due || '').slice(0, 10) === (task.due || '').slice(0, 10)
    );
  for (const item of items) {
    if (item.status !== 'pending') continue;
    const k =
      item.kind === 'kadaiAdd'
        ? 'kadai'
        : item.kind === 'freetaskAdd'
          ? 'tasks'
          : null;
    if (k !== kind) continue;
    const task = tempTaskFromAdd(kind, item.payload);
    if (!task || hasTemp(task.id)) continue;
    // 追加直後に削除が保留されていたら足し直さない（復活防止）
    const deletePending = items.some(
      (i) =>
        i.status === 'pending' &&
        i.kind === 'taskDelete' &&
        !i.payload.undo &&
        String(i.payload.id) === task.id
    );
    if (deletePending) continue;
    // 応答喪失で実タスクが既に届いていたら一時行と二重表示しない
    if (hasRealTwin(task)) continue;
    out = [...out, task as T];
  }
  for (let i = recentAdds.length - 1; i >= 0; i--) {
    const add = recentAdds[i];
    if (now - add.atMs > RECENT_TASK_OP_TTL_MS) {
      recentAdds.splice(i, 1);
      continue;
    }
    if (add.kind !== kind) continue;
    if (!hasTemp(add.task.id) && !hasRealTwin(add.task)) {
      out = [...out, add.task as T];
    }
  }
  return out;
}

export function applyPendingToTasks<T extends api.DashTask>(
  tasks: T[],
  kind?: 'kadai' | 'tasks'
): T[] {
  const pending = items.filter((i) => i.status === 'pending');
  let out = tasks;
  // 完了直後（recent）を先に、保留中（pending）を後に重ねる。
  // 逆順だと、チェック成功直後に未完了へ戻す保留操作が
  // recent の完了表示に上書きされて巻き戻る。
  if (recentTaskOps.size) {
    const now = Date.now();
    for (const [id, op] of recentTaskOps) {
      if (now - op.atMs > RECENT_TASK_OP_TTL_MS) {
        recentTaskOps.delete(id);
        continue;
      }
      if (op.deleted) {
        out = out.filter((t) => t.id !== id);
      } else {
        out = out.map((t) =>
          t.id === id
            ? {
                ...t,
                ...(op.done !== undefined ? { done: op.done } : {}),
                ...(op.date !== undefined ? { date: op.date } : {}),
              }
            : t
        );
      }
    }
  }
  for (const item of pending) {
    const p = item.payload;
    if (item.kind === 'toggle') {
      const id = String(p.id);
      const done = !!p.done;
      out = out.map((t) => (t.id === id ? { ...t, done } : t));
    } else if (item.kind === 'taskDelete') {
      if (p.undo) continue; // 復元は削除ではない
      const id = String(p.id);
      out = out.filter((t) => t.id !== id);
    } else if (item.kind === 'taskSetDate') {
      const id = String(p.id);
      const date = String(p.date ?? '');
      out = out.map((t) => (t.id === id ? { ...t, date } : t));
    }
  }
  if (kind) out = overlayAdds(out, kind);
  // 追加 overlay の後に保留削除をもう一度効かせる（一時タスクの復活防止）
  for (const item of pending) {
    if (item.kind === 'taskDelete' && !item.payload.undo) {
      const id = String(item.payload.id);
      out = out.filter((t) => t.id !== id);
    }
  }
  return out;
}

export function applyPendingToData(data: api.DashData): api.DashData {
  const pending = items.filter((i) => i.status === 'pending');
  if (
    !pending.length &&
    !recentTaskOps.size &&
    !recentRecordOps.size &&
    !recentAdds.length
  )
    return data;
  let todayRecords = data.todayRecords;
  // 完了直後（recent）を先に、保留中（pending）を後に重ねる
  // （新しい操作が古い門番に上書きされないように）
  if (recentRecordOps.size) {
    const now = Date.now();
    for (const [id, op] of recentRecordOps) {
      if (now - op.atMs > RECENT_TASK_OP_TTL_MS) {
        recentRecordOps.delete(id);
        continue;
      }
      if (op.deleted) {
        todayRecords = todayRecords.filter((r) => r.id !== id);
      } else {
        todayRecords = todayRecords.map((r) =>
          r.id === id
            ? {
                ...r,
                ...(op.name !== undefined ? { name: op.name } : {}),
                ...(op.start !== undefined ? { start: op.start } : {}),
                ...(op.end !== undefined && !r.end ? { end: op.end } : {}),
                ...(op.memo !== undefined ? { memo: op.memo } : {}),
              }
            : r
        );
      }
    }
  }
  for (const item of pending) {
    const p = item.payload;
    if (item.kind === 'recordStop') {
      const id = resolveId(String(p.id));
      const stoppedAt = typeof p.stoppedAt === 'string' ? p.stoppedAt : null;
      todayRecords = todayRecords.map((r) =>
        r.id === id && !r.end && stoppedAt ? { ...r, end: stoppedAt } : r
      );
    } else if (item.kind === 'recordDelete') {
      const id = resolveId(String(p.id));
      todayRecords = todayRecords.filter((r) => r.id !== id);
    } else if (item.kind === 'recordUpdate') {
      const id = resolveId(String(p.id));
      todayRecords = todayRecords.map((r) =>
        r.id === id
          ? {
              ...r,
              ...(typeof p.name === 'string' ? { name: p.name } : {}),
              ...(typeof p.start === 'string' && p.start ? { start: p.start } : {}),
              ...(typeof p.end === 'string' ? { end: p.end || null } : {}),
              ...(typeof p.memo === 'string' ? { memo: p.memo } : {}),
            }
          : r
      );
    }
  }
  // 計測中記録も保留・完了直後の停止／削除／編集終了で消す。
  // ここを重ねないと、取得結果の openRecord が syncOpenRecord 経由で
  // 計測表示を復活させる（削除しても止まらない、の経路）。
  let openRecord = data.openRecord;
  if (openRecord) {
    for (const item of pending) {
      const p = item.payload;
      if (
        item.kind !== 'recordStop' &&
        item.kind !== 'recordDelete' &&
        item.kind !== 'recordUpdate'
      )
        continue;
      if (resolveId(String(p.id)) !== openRecord.id) continue;
      if (
        item.kind === 'recordStop' ||
        item.kind === 'recordDelete' ||
        (typeof p.end === 'string' && p.end)
      ) {
        openRecord = null;
        break;
      }
      openRecord = {
        ...openRecord,
        ...(typeof p.name === 'string' ? { name: p.name } : {}),
        ...(typeof p.start === 'string' && p.start ? { start: p.start } : {}),
        ...(typeof p.memo === 'string' ? { memo: p.memo } : {}),
      };
    }
  }
  if (openRecord && recentRecordOps.size) {
    const op = recentRecordOps.get(openRecord.id);
    if (op && (op.deleted || op.end)) openRecord = null;
  }
  return {
    ...data,
    openRecord,
    // 追加直後のフリータスクは今日分だけ今日のタスクへ重ねる
    todayTasks: overlayAdds(
      applyPendingToTasks(data.todayTasks),
      'tasks'
    ).filter(
      (t) =>
        !String(t.id).startsWith('temp-') ||
        (t.date || '').slice(0, 10) === data.today
    ),
    kadai: overlayAdds(applyPendingToTasks(data.kadai), 'kadai'),
    todayRecords,
  };
}

/** 追加系の保留があるか（取得結果にまだ現れないため再取得が要る） */
export function hasPendingAdds(): boolean {
  return items.some(
    (i) =>
      i.status === 'pending' &&
      (i.kind === 'kadaiAdd' || i.kind === 'freetaskAdd' || i.kind === 'recordStart')
  );
}

export type MutationOutcome<T> =
  | { status: 'done'; value: T }
  | { status: 'queued'; queuedReason: QueuedReason };

/**
 * 書き込みをキュー経由で実行する。
 * - 送信できたら {status:'done', value}
 * - オフライン等で残ったら {status:'queued'}（呼び出し側は楽観表示を維持）
 * - 恒久失敗は throw（呼び出し側がロールバックする）
 */
export async function runMutation<T = unknown>(
  kind: MutationKind,
  payload: Record<string, unknown>,
  label: string
): Promise<MutationOutcome<T>> {
  await loadQueue();
  if (kind === 'recordStop' || kind === 'recordDelete') {
    // 停止・削除が確定した時点で終了済みとして記録する（一時ID・実ID両方）。
    // 開始直後の停止では実IDへの解決がこの時点で済んでいるため、
    // サーバー停止未着の再取得で計測表示が復活しない。
    // 削除も同じ（2026-12-14 本人報告: 進行中記録を削除しても
    // 止まらず、再取得で復活していた）。
    const rawId = String(payload.id ?? '');
    noteRecordStopped(rawId, Date.now());
    noteRecordStopped(resolveId(rawId), Date.now());
  } else if (kind === 'recordUpdate') {
    // 編集で終了時刻を入れたら停止と同じく門番へ、空に戻したら
    // 再開として門番から外す
    const rawId = String(payload.id ?? '');
    if (typeof payload.end === 'string' && payload.end) {
      noteRecordStopped(rawId, Date.now());
      noteRecordStopped(resolveId(rawId), Date.now());
    } else if (payload.end === '') {
      forgetRecordStopped(rawId);
      forgetRecordStopped(resolveId(rawId));
    }
  }
  const item = enqueue(kind, payload, label);
  const { results } = await flushQueue();
  if (results.has(item.id)) {
    return { status: 'done', value: results.get(item.id) as T };
  }
  const current = items.find((i) => i.id === item.id);
  if (current?.status === 'failed') {
    if (current.lastStatus) {
      throw new api.ApiError(
        current.lastStatus,
        current.lastError || '送信に失敗しました'
      );
    }
    throw new Error(current.lastError || '送信に失敗しました');
  }
  return {
    status: 'queued',
    queuedReason: current
      ? queuedReasonOf(current)
      : { kind: 'network' as const },
  };
}

/** 失敗した項目を再送対象に戻して送信する */
export async function retryFailed(): Promise<FlushResult> {
  await loadQueue();
  items = items.map((i) =>
    i.status === 'failed' ? { ...i, status: 'pending' as const } : i
  );
  persist();
  emit();
  return flushQueue();
}

/** 項目を破棄する（失敗項目の手動破棄用） */
export function discardItem(id: string): void {
  const item = items.find((i) => i.id === id);
  items = items.filter((i) => i.id !== id);
  persist();
  emit();
  if (item && CALENDAR_KINDS.includes(item.kind)) {
    clearCalPendingForItem(item);
  }
}

/**
 * 未送信のタイマー開始が残っている場合、その一時レコードを返す。
 * 起動時に timerStore へ種をまき、計測中表示を復元するために使う。
 */
export function pendingOpenRecord(): DashRecord | null {
  let open: DashRecord | null = null;
  for (const item of items) {
    if (item.status !== 'pending') continue;
    if (item.kind === 'recordStart') {
      const p = item.payload;
      open = {
        id: (p.tempId as string) || item.id,
        // 保留アクション由来で名前が欠けることがある（旧ウィジェットの
        // 再開アクション等）。表示側の前提を壊さないよう文字列に寄せる
        name: typeof p.name === 'string' ? p.name : '',
        start: typeof p.startedAt === 'string' ? p.startedAt : '',
        end: null,
        memo: '',
        materialId: (p.materialId as string | null) ?? null,
        material: (p.material as string) || '',
        subject: (p.subject as string) || '',
      };
    } else if (open && item.kind === 'recordStop') {
      const rawId = item.payload.id as string;
      if (resolveId(rawId) === open.id || rawId === open.id) open = null;
    } else if (open && item.kind === 'recordDelete') {
      // 未送信の開始を削除した場合は計測中表示を復元しない
      const rawId = item.payload.id as string;
      if (resolveId(rawId) === open.id || rawId === open.id) open = null;
    } else if (
      open &&
      item.kind === 'recordUpdate' &&
      typeof item.payload.end === 'string' &&
      item.payload.end
    ) {
      const rawId = item.payload.id as string;
      if (resolveId(rawId) === open.id || rawId === open.id) open = null;
    }
  }
  return open;
}
