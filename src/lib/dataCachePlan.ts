import type {
  DashData,
  MockExamsResponse,
  MonthResponse,
  StatsResponse,
} from './api';
import { fmtDateMd, fmtTime, isoJstFromEpochMs } from './date';

/**
 * Phase 47: オフライン起動時の読み取りキャッシュ（純粋ロジック）。
 *
 * /api/data と /api/month の最後に成功した応答を AsyncStorage へ保存し、
 * 取得に失敗したときはキャッシュを表示して「前回のデータ」である旨を
 * 小さく知らせる。書き込みは従来どおりオフラインキューが担う。
 * ここは保存形式の解析・妥当性判定・フォールバック判定だけを持ち、
 * AsyncStorage と通信は dataCache.ts が担当する。
 */

export const DATA_CACHE_KEY = 'dash_data_cache_v1';
export const MONTH_CACHE_PREFIX = 'dash_month_cache_v1:';
export const STATS_CACHE_KEY = 'dash_stats_cache_v1';
export const MOCK_EXAMS_CACHE_KEY = 'dash_mock_exams_cache_v1';

export function monthCacheKey(ym: string): string {
  return `${MONTH_CACHE_PREFIX}${ym}`;
}

export interface CacheEnvelope<T> {
  savedAt: number;
  payload: T;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isTaskArray(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    v.every(
      (t) =>
        isRecord(t) &&
        typeof t.id === 'string' &&
        typeof t.title === 'string' &&
        typeof t.done === 'boolean'
    )
  );
}

/** キャッシュとして使える /api/data の形か（壊れた保存値で画面を落とさない） */
export function isDashData(v: unknown): v is DashData {
  if (!isRecord(v)) return false;
  if (typeof v.today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.today)) {
    return false;
  }
  if (!isTaskArray(v.todayTasks) || !isTaskArray(v.kadai)) return false;
  if (!Array.isArray(v.todayRecords)) return false;
  if (!Array.isArray(v.materials) || !Array.isArray(v.taskOptions)) {
    return false;
  }
  if (v.openRecord !== null && !isRecord(v.openRecord)) return false;
  return true;
}

/** キャッシュとして使える /api/month の形か（ym 指定時は一致も見る） */
export function isMonthResponse(
  v: unknown,
  ym?: string
): v is MonthResponse {
  if (!isRecord(v)) return false;
  if (typeof v.ym !== 'string' || !/^\d{4}-\d{2}$/.test(v.ym)) return false;
  if (ym && v.ym !== ym) return false;
  return isTaskArray(v.tasks) && isTaskArray(v.kadai);
}

/** キャッシュとして使える /api/stats の形か（Phase 52: 統計の即時表示用） */
export function isStatsResponse(v: unknown): v is StatsResponse {
  if (!isRecord(v)) return false;
  if (typeof v.today !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.today)) {
    return false;
  }
  if (!Array.isArray(v.days) || !Array.isArray(v.recent)) return false;
  return v.days.every(
    (d) =>
      isRecord(d) &&
      typeof d.date === 'string' &&
      typeof d.total === 'number' &&
      typeof d.count === 'number' &&
      isRecord(d.by)
  );
}

/** キャッシュとして使える /api/mock-exams の形か（模試カルテの即時表示用） */
export function isMockExamsResponse(v: unknown): v is MockExamsResponse {
  if (!isRecord(v) || !Array.isArray(v.items)) return false;
  return v.items.every(
    (i) =>
      isRecord(i) &&
      typeof i.id === 'string' &&
      typeof i.exam === 'string' &&
      typeof i.date === 'string' &&
      typeof i.subject === 'string' &&
      typeof i.question === 'string' &&
      typeof i.max === 'number' &&
      typeof i.score === 'number'
  );
}

/** 保存文字列を封筒として読む。壊れていれば null（キャッシュ無し扱い） */
export function parseCacheEnvelope<T>(
  raw: string | null | undefined,
  validate: (v: unknown) => v is T
): CacheEnvelope<T> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt)) {
      return null;
    }
    if (!validate(parsed.payload)) return null;
    return { savedAt: parsed.savedAt, payload: parsed.payload };
  } catch {
    return null;
  }
}

export type FetchResolution<T> =
  | { kind: 'fresh'; value: T }
  | { kind: 'cache'; value: T; cachedAt: number }
  | { kind: 'error'; error: unknown };

/**
 * 取得結果とキャッシュから表示すべきものを決める。
 * 認証エラー（401）はキャッシュで誤魔化さず error にする
 * （再ログイン導線を壊さないため）。
 */
export function resolveFetch<T>(
  result: { ok: true; value: T } | { ok: false; error: unknown },
  cache: CacheEnvelope<T> | null,
  isAuthError: (e: unknown) => boolean
): FetchResolution<T> {
  if (result.ok) return { kind: 'fresh', value: result.value };
  if (isAuthError(result.error)) return { kind: 'error', error: result.error };
  if (cache) return { kind: 'cache', value: cache.payload, cachedAt: cache.savedAt };
  return { kind: 'error', error: result.error };
}

/** キャッシュ表示の理由（api.ts の FetchFailure と同じ形） */
export interface CacheFailure {
  kind: 'network' | 'server';
  detail?: string;
}

function cachedWhenText(cachedAt: number, today: string): string {
  const iso = isoJstFromEpochMs(cachedAt);
  const date = iso.slice(0, 10);
  return date === today
    ? `${fmtTime(iso)}時点`
    : `${fmtDateMd(date)} ${fmtTime(iso)}時点`;
}

/**
 * キャッシュ表示中の案内文（取得時刻つき）。
 * 「オフライン」と断定するのは本当に通信できないとき（network）だけで、
 * サーバーからエラー応答が返ったときはその旨を出す。
 * failure が無いときは取得中の控え表示として中立な文にする。
 */
export function cacheNoticeText(
  cachedAt: number,
  today: string,
  failure: CacheFailure | null
): string {
  const when = cachedWhenText(cachedAt, today);
  if (!failure) {
    return `前回のデータを表示しています（${when}）`;
  }
  if (failure.kind === 'server') {
    const detail = failure.detail ? `${failure.detail}・` : '';
    return `サーバーエラーのため前回のデータを表示しています（${detail}${when}）・自動で再取得します`;
  }
  return `通信できないため前回のデータを表示しています（${when}）・自動で再取得します`;
}

/** 旧名（互換用）。通信断として扱う */
export function offlineNoticeText(cachedAt: number, today: string): string {
  return cacheNoticeText(cachedAt, today, { kind: 'network' });
}

/**
 * キャッシュ表示中の自動再取得の待ち時間（ms）。
 * 失敗が続くほど間隔を空け、上限で頭打ちにする。
 */
export function cacheRetryDelayMs(consecutiveFailures: number): number {
  const n = Math.max(0, Math.floor(consecutiveFailures));
  return Math.min(60000, 10000 * 2 ** n);
}
