import type { DashData, MonthResponse } from './api';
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

/** オフライン表示の案内文（キャッシュの取得時刻つき） */
export function offlineNoticeText(cachedAt: number, today: string): string {
  const iso = isoJstFromEpochMs(cachedAt);
  const date = iso.slice(0, 10);
  const when =
    date === today
      ? `${fmtTime(iso)}時点`
      : `${fmtDateMd(date)} ${fmtTime(iso)}時点`;
  return `オフラインのため前回のデータを表示しています（${when}）`;
}
