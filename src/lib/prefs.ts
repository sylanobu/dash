import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { useSyncExternalStore } from 'react';

// Phase 10（項目12）: ハプティクスの ON/OFF 設定。
// 保存先はトークンと同じ流儀（ネイティブ = SecureStore、Web = localStorage）。
// 既定は ON。読み込み前も既定値で動作する（loadPrefs は起動時に呼ぶ）。
// （Phase 8 で空モジュール化されていた表示設定ストアの後継）
// Phase 18: 終了サウンド廃止に伴い 'sound' キーを削除。端末に残る
// pref_sound の保存値は未使用のまま無害に放置される。

export type PrefKey = 'haptics';

const STORE_KEYS: Record<PrefKey, string> = {
  haptics: 'pref_haptics',
};

let cache: Record<PrefKey, boolean> = { haptics: true };
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export async function loadPrefs(): Promise<void> {
  const next = { ...cache };
  for (const key of Object.keys(STORE_KEYS) as PrefKey[]) {
    try {
      const raw =
        Platform.OS === 'web'
          ? window.localStorage.getItem(STORE_KEYS[key])
          : await SecureStore.getItemAsync(STORE_KEYS[key]);
      if (raw === '0') next[key] = false;
      else if (raw === '1') next[key] = true;
    } catch {
      /* 読めなければ既定値のまま */
    }
  }
  cache = next;
  notify();
}

export function prefEnabled(key: PrefKey): boolean {
  return cache[key];
}

export function setPref(key: PrefKey, value: boolean): void {
  cache = { ...cache, [key]: value };
  notify();
  const raw = value ? '1' : '0';
  if (Platform.OS === 'web') {
    try {
      window.localStorage.setItem(STORE_KEYS[key], raw);
    } catch {
      /* noop */
    }
    return;
  }
  SecureStore.setItemAsync(STORE_KEYS[key], raw).catch(() => {});
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function usePref(key: PrefKey): boolean {
  return useSyncExternalStore(subscribe, () => cache[key]);
}

/* ---------- Phase 13（項目D）: 表示するカレンダーの選択 ----------
 * 非表示にしたカレンダー名の配列を保持する（既定は空 = 全表示）。
 * カレンダータブ・時間割・週間表示はこの一覧で予定を絞る。 */
const HIDDEN_CALS_KEY = 'pref_hidden_calendars';
let hiddenCals: string[] = [];

export async function loadHiddenCalendars(): Promise<void> {
  try {
    const raw =
      Platform.OS === 'web'
        ? window.localStorage.getItem(HIDDEN_CALS_KEY)
        : await SecureStore.getItemAsync(HIDDEN_CALS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        hiddenCals = parsed.filter((x): x is string => typeof x === 'string');
        notify();
      }
    }
  } catch {
    /* 読めなければ全表示のまま */
  }
}

export function setCalendarHidden(name: string, hidden: boolean): void {
  hiddenCals = hidden
    ? [...hiddenCals.filter((c) => c !== name), name]
    : hiddenCals.filter((c) => c !== name);
  notify();
  const raw = JSON.stringify(hiddenCals);
  if (Platform.OS === 'web') {
    try {
      window.localStorage.setItem(HIDDEN_CALS_KEY, raw);
    } catch {
      /* noop */
    }
    return;
  }
  SecureStore.setItemAsync(HIDDEN_CALS_KEY, raw).catch(() => {});
}

export function useHiddenCalendars(): string[] {
  return useSyncExternalStore(subscribe, () => hiddenCals);
}
