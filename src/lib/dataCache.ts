import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import {
  ApiError,
  DashData,
  FetchFailure,
  MockExamsResponse,
  MonthResponse,
  StatsResponse,
  classifyFetchFailure,
  fetchData,
  fetchMonth,
  fetchStats,
  getMockExams,
} from './api';
import {
  CacheEnvelope,
  DATA_CACHE_KEY,
  MOCK_EXAMS_CACHE_KEY,
  MONTH_CACHE_PREFIX,
  STATS_CACHE_KEY,
  cacheRetryDelayMs,
  isDashData,
  isMockExamsResponse,
  isMonthResponse,
  isStatsResponse,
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
  /** キャッシュに寄せた理由（fresh のときは null）。案内文の出し分け用 */
  failure: FetchFailure | null;
}

const isAuthError = (e: unknown): boolean =>
  e instanceof ApiError && e.status === 401;

// 古い応答が新しいキャッシュを上書きしないための保存ガード。
// savedAt は取得開始時刻で渡し、キーごとに単調増加させる。
// キャッシュ削除をまたいだ取得結果も保存しない。
const lastSavedAtByKey = new Map<string, number>();
let cacheGeneration = 0;

async function saveEnvelope(
  key: string,
  payload: unknown,
  now: number,
  generation?: number
): Promise<void> {
  if (generation != null && generation !== cacheGeneration) return;
  if (now < (lastSavedAtByKey.get(key) ?? 0)) return;
  lastSavedAtByKey.set(key, now);
  try {
    await AsyncStorage.setItem(key, JSON.stringify({ savedAt: now, payload }));
  } catch {
    /* 保存できなくても動作は続ける */
  }
}

export async function saveDataCache(
  data: DashData,
  now: number = Date.now(),
  generation?: number
): Promise<void> {
  await saveEnvelope(DATA_CACHE_KEY, data, now, generation);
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
  now: number = Date.now(),
  generation?: number
): Promise<void> {
  await saveEnvelope(monthCacheKey(ym), payload, now, generation);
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
  const startedAt = Date.now();
  const generation = cacheGeneration;
  let result: { ok: true; value: DashData } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await fetchData() };
  } catch (error) {
    result = { ok: false, error };
  }
  if (result.ok) {
    const now = Date.now();
    await saveDataCache(result.value, startedAt, generation);
    return { data: result.value, fromCache: false, cachedAt: now, failure: null };
  }
  const resolved = resolveFetch(result, await loadDataCache(), isAuthError);
  if (resolved.kind === 'cache') {
    return {
      data: resolved.value,
      fromCache: true,
      cachedAt: resolved.cachedAt,
      failure: classifyFetchFailure(result.error),
    };
  }
  throw result.error;
}

/** /api/month を取得し、成功時は保存、失敗時はキャッシュへ寄せる */
export async function fetchMonthWithCache(
  ym: string
): Promise<CachedFetch<MonthResponse>> {
  const startedAt = Date.now();
  const generation = cacheGeneration;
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
    await saveMonthCache(ym, result.value, startedAt, generation);
    return { data: result.value, fromCache: false, cachedAt: now, failure: null };
  }
  const resolved = resolveFetch(result, await loadMonthCache(ym), isAuthError);
  if (resolved.kind === 'cache') {
    return {
      data: resolved.value,
      fromCache: true,
      cachedAt: resolved.cachedAt,
      failure: classifyFetchFailure(result.error),
    };
  }
  throw result.error;
}

export async function saveStatsCache(
  stats: StatsResponse,
  now: number = Date.now(),
  generation?: number
): Promise<void> {
  await saveEnvelope(STATS_CACHE_KEY, stats, now, generation);
}

export async function loadStatsCache(): Promise<CacheEnvelope<StatsResponse> | null> {
  try {
    return parseCacheEnvelope(
      await AsyncStorage.getItem(STATS_CACHE_KEY),
      isStatsResponse
    );
  } catch {
    return null;
  }
}

/**
 * /api/stats を取得し、成功時は保存、失敗時はキャッシュへ寄せる（Phase 52）。
 * 統計画面はキャッシュを即表示し、取得は裏で走らせるための読み取り層。
 */
export async function fetchStatsWithCache(): Promise<CachedFetch<StatsResponse>> {
  const startedAt = Date.now();
  const generation = cacheGeneration;
  let result: { ok: true; value: StatsResponse } | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await fetchStats() };
  } catch (error) {
    result = { ok: false, error };
  }
  if (result.ok) {
    const now = Date.now();
    await saveStatsCache(result.value, startedAt, generation);
    return { data: result.value, fromCache: false, cachedAt: now, failure: null };
  }
  const resolved = resolveFetch(result, await loadStatsCache(), isAuthError);
  if (resolved.kind === 'cache') {
    return {
      data: resolved.value,
      fromCache: true,
      cachedAt: resolved.cachedAt,
      failure: classifyFetchFailure(result.error),
    };
  }
  throw result.error;
}

export async function saveMockExamsCache(
  data: MockExamsResponse,
  now: number = Date.now(),
  generation?: number
): Promise<void> {
  await saveEnvelope(MOCK_EXAMS_CACHE_KEY, data, now, generation);
}

export async function loadMockExamsCache(): Promise<CacheEnvelope<MockExamsResponse> | null> {
  try {
    return parseCacheEnvelope(
      await AsyncStorage.getItem(MOCK_EXAMS_CACHE_KEY),
      isMockExamsResponse
    );
  } catch {
    return null;
  }
}

/**
 * /api/mock-exams を取得し、成功時は保存、失敗時はキャッシュへ寄せる。
 * 模試カルテはキャッシュを即表示し、取得は裏で走らせるための読み取り層。
 */
export async function fetchMockExamsWithCache(): Promise<CachedFetch<MockExamsResponse>> {
  const startedAt = Date.now();
  const generation = cacheGeneration;
  let result:
    | { ok: true; value: MockExamsResponse }
    | { ok: false; error: unknown };
  try {
    result = { ok: true, value: await getMockExams() };
  } catch (error) {
    result = { ok: false, error };
  }
  if (result.ok) {
    const now = Date.now();
    await saveMockExamsCache(result.value, startedAt, generation);
    return { data: result.value, fromCache: false, cachedAt: now, failure: null };
  }
  const resolved = resolveFetch(
    result,
    await loadMockExamsCache(),
    isAuthError
  );
  if (resolved.kind === 'cache') {
    return {
      data: resolved.value,
      fromCache: true,
      cachedAt: resolved.cachedAt,
      failure: classifyFetchFailure(result.error),
    };
  }
  throw result.error;
}

/**
 * キャッシュ表示中の自動再取得。
 *
 * active（キャッシュ表示中）の間、間隔を空けながら refetch を繰り返し、
 * アプリがフォアグラウンドへ戻ったときは即座に再取得する。
 * refetch が true（fresh 取得成功）を返したら打ち切る。
 * 手動の再読み込み操作なしで最新化するための仕組み。
 */
export function useAutoRefetchWhenCached(
  active: boolean,
  refetch: () => Promise<boolean>
): void {
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (!alive) return;
      timer = setTimeout(() => void attempt(), cacheRetryDelayMs(failures));
    };
    const attempt = async () => {
      if (!alive) return;
      let ok = false;
      try {
        ok = await refetchRef.current();
      } catch {
        ok = false;
      }
      if (!alive || ok) return;
      failures++;
      schedule();
    };
    schedule();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && alive) {
        if (timer) clearTimeout(timer);
        failures = 0;
        void attempt();
      }
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [active]);
}

/** 読み取りキャッシュをすべて消す（ログアウト・設定のキャッシュ削除用） */
export async function clearDataCaches(): Promise<void> {
  cacheGeneration++;
  lastSavedAtByKey.clear();
  try {
    const keys = await AsyncStorage.getAllKeys();
    const targets = keys.filter(
      (k) =>
        k === DATA_CACHE_KEY ||
        k === STATS_CACHE_KEY ||
        k === MOCK_EXAMS_CACHE_KEY ||
        k.startsWith(MONTH_CACHE_PREFIX)
    );
    if (targets.length) await AsyncStorage.multiRemove(targets);
  } catch {
    /* 消せなくても動作は続ける */
  }
}
