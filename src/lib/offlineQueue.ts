import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import * as api from './api';
import { DashRecord } from './api';
import {
  getCalData,
  refreshCalWeek,
  registerCalPending,
} from './calStore';
import { mondayOf } from './date';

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
export const MAX_QUEUE_ATTEMPTS = 3;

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
  toggle: (p) => api.toggleTask(p.id as string, p.done as boolean),
  recordStart: async (p) => {
    const tempId = p.tempId as string;
    const startedAt = p.startedAt as string;
    const data = await api.fetchData().catch(() => null);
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
      (p.subject as string) || undefined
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
  taskSetDate: (p) => api.taskSetDate(p.id as string, p.date as string),
  taskDelete: async (p) => {
    try {
      await api.taskDelete(p.id as string, p.undo as boolean | undefined);
    } catch (e) {
      if (!isNotFound(e) || p.undo) throw e;
    }
  },
  kadaiAdd: (p) => api.kadaiAdd(p as Parameters<typeof api.kadaiAdd>[0]),
  freetaskAdd: (p) =>
    api.freetaskAdd(p as Parameters<typeof api.freetaskAdd>[0]),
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

function reregisterCalPending(item: QueuedMutation): void {
  const p = item.payload;
  const resulting = getCalData()?.events;
  switch (item.kind) {
    case 'calendarAdd':
      registerCalPending(
        { kind: 'add', local: p.localEvents as never },
        resulting
      );
      break;
    case 'calendarUpdate':
      registerCalPending(
        {
          kind: 'edit',
          ev: p.ev as never,
          local: p.localEvents as never,
          scope: p.scope as never,
        },
        resulting
      );
      break;
    case 'calendarDelete':
      registerCalPending(
        { kind: 'delete', ev: p.ev as never, scope: p.scope as never },
        resulting
      );
      break;
    case 'calendarCopy':
      registerCalPending(
        { kind: 'copy', ev: p.ev as never, local: p.localEvents as never },
        resulting
      );
      break;
    default:
      break;
  }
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

function enqueue(
  kind: MutationKind,
  payload: Record<string, unknown>,
  label: string
): QueuedMutation {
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
    const existing = items.find(
      (it) => it.status === 'pending' && coalesceKey(it) === key
    );
    if (existing) {
      existing.payload = payload;
      existing.label = label;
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
        const value = await executors[item.kind](item.payload);
        results.set(item.id, value);
        items = items.filter((i) => i.id !== item.id);
        processed++;
        if (CALENDAR_KINDS.includes(item.kind)) scheduleCalRefresh(item);
        persist();
        emit();
      } catch (e) {
        item.attempts++;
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
  items = items.filter((i) => i.id !== id);
  persist();
  emit();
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
        id: p.tempId as string,
        name: p.name as string,
        start: p.startedAt as string,
        end: null,
        memo: '',
        materialId: (p.materialId as string | null) ?? null,
        material: (p.material as string) || '',
        subject: (p.subject as string) || '',
      };
    } else if (
      item.kind === 'recordStop' &&
      open &&
      resolveId(item.payload.id as string) === open.id
    ) {
      open = null;
    } else if (
      item.kind === 'recordStop' &&
      open &&
      (item.payload.id as string) === open.id
    ) {
      open = null;
    }
  }
  return open;
}
