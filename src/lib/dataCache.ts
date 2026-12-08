import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ApiError,
  DashData,
  MonthResponse,
  fetchData,
  fetchMonth,
} from './api';
import {
  CacheEnvelope,
  DATA_CACHE_KEY,
  MONTH_CACHE_PREFIX,
  isDashData,
  isMonthResponse,
  monthCacheKey,
  parseCacheEnvelope,
  resolveFetch,
} from './dataCachePlan';

/**
 * Phase 47: /api/data・/api/month の最終成功応答を AsyncStorage へ保存し、
 * 取得失敗時（401 を除く）にキャッシュへフォールバックする読み取り層。
 *
 * - 保存するのはサーバー応答そのものだけ（楽観表示中のローカル変更は
 *   保存しない。未送信の書き込みはオフラインキューが保持する）。
 * - 認証トークンはここでは扱わない（保存先は従来どおり SecureStore）。
 * - ログアウトと設定のキャッシュ削除で消える。
 */

export interface CachedFetch<T> {
  data: T;
  /** キャッシュ表示かどうか（true のとき画面は案内を出し、再同期は失敗扱い） */
  fromCache: boolean;
  /** 表示中データの取得時刻（epoch ms）。fresh のときは取得直後の時刻 */
  cachedAt: number | null;
}

const isAuthError = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 401;

export async function saveDataCache(
  data: DashData,
  now: number = Date.now()
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      DATA_CACHE_KEY,
      JSON.stringify({ savedAt: now, payload: data })
    );
  } catch {
    /* 保存できなくても動作は続ける */
  }
}

export async function loadDataCache(): Promise<CacheEnvelope<DashData> | null> {
  try {
    return parseCacheEnvelope(
      await AsyncStorage.getItem(DATA_CACHE_KEY),
      isDashData
    );
  } catch {
    return null;
  }
}

export async function saveMonthCache(
  ym: string,
  payload: MonthResponse,
  now: number = Date.now()
): Promise<void> {
  try {
    await AsyncStorage.setItem(
      monthCacheKey(ym),
      JSON.stringify({ savedAt: now, payload })
    );
  } catch {
    /* 保存できなくても動作は続ける */
  }
}

export async function loadMonthCache(
  ym: string
): Promise<CacheEnvelope<MonthResponse> | null> {
  try {
    return parseCacheEnvelope(
      await AsyncStorage.getItem(monthCacheKey(ym)),
      (v): v is MonthResponse => isMonthResponse(v, ym)
    );
  } catch {
    return null;
  }
}

/** /api/data を取得し、成功時は保存、失敗時はキャッシュへ寄せる */
export async function fetchDataWithCache(): Promise<CachedFetch<DashData>> {
  let result: { ok: true; value: DashData } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await fetchData() };
  } catch (error) {
    result = { ok: false, error };
  }
  if (result.ok) {
    const now = Date.now();
    await saveDataCache(result.value, now);
    return { data: result.value, fromCache: false, cachedAt: now };
  }
  const resolved = resolveFetch(result, await loadDataCache(), isAuthError);
  if (resolved.kind === 'cache') {
    return { data: resolved.value, fromCache: true, cachedAt: resolved.cachedAt };
  }
  throw result.error;
}

/** /api/month を取得し、成功時は保存、失敗時はキャッシュへ寄せる */
export async function fetchMonthWithCache(
  ym: string
): Promise<CachedFetch<MonthResponse>> {
  let result:
    | { ok: true; value: MonthResponse }
    | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await fetchMonth(ym) };
  } catch (error) {
    result = { ok: false, error };
  }
  if (result.ok) {
    const now = Date.now();
    await saveMonthCache(ym, result.value, now);
    return { data: result.value, fromCache: false, cachedAt: now };
  }
  const resolved = resolveFetch(result, await loadMonthCache(ym), isAuthError);
  if (resolved.kind === 'cache') {
    return { data: resolved.value, fromCache: true, cachedAt: resolved.cachedAt };
  }
  throw result.error;
}

/** 読み取りキャッシュをすべて消す（ログアウト・設定のキャッシュ削除用） */
export async function clearDataCaches(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const targets = keys.filter(
      (k) => k === DATA_CACHE_KEY || k.startsWith(MONTH_CACHE_PREFIX)
    );
    if (targets.length) await AsyncStorage.multiRemove(targets);
  } catch {
    /* 消せなくても動作は続ける */
  }
}
