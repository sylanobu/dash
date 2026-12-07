import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { useSyncExternalStore } from 'react';

// Phase 10（項目12）: ハプティクスの ON/OFF 設定。
// 保存先はトークンと同じ流儀（ネイティブ = SecureStore、Web = localStorage）。
// 既定は ON。読み込み前も既定値で動作する（loadPrefs は起動時に呼ぶ）。
// （Phase 8 で空モジュール化されていた表示設定ストアの後継）
// Phase 18: 終了サウンド廃止に伴い 'sound' キーを削除。端末に残る
// pref_sound の保存値は未使用のまま無害に放置される。

export type PrefKey = 'haptics' | 'eventKit' | 'morningNotify' | 'badge';

const STORE_KEYS: Record<PrefKey, string> = {
  haptics: 'pref_haptics',
  // Phase 44: 端末カレンダー（EventKit）連携。既定 OFF（設定トグルで有効化）
  eventKit: 'pref_eventkit',
  // Phase 44: 朝の通知（ローカル通知）。既定 ON
  morningNotify: 'pref_morning_notify',
  // Phase 45: アイコンバッジ（今日の残りタスク数）。既定 ON
  badge: 'pref_badge',
};

let cache: Record<PrefKey, boolean> = {
  haptics: true,
  eventKit: false,
  morningNotify: true,
  badge: true,
};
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

/* ---------- Phase 13（項目D）+ Phase 21（追加仕様その3）:
 * 表示するカレンダーの選択 ----------
 * 既定の規則（Phase 21）: 自分のカレンダーは表示、共有カレンダー
 * （他人が所有）は非表示。ユーザーの上書きは2つのリストで保持する:
 * - pref_hidden_calendars: 明示的にオフにしたカレンダー
 * - pref_shown_calendars: 明示的にオンにしたカレンダー（共有の既定
 *   非表示を覆すために必要）
 * 実効的な非表示 = 明示オフ ∪ （共有 かつ 明示オンでない）。
 * カレンダータブ・時間割・週間表示はこの実効一覧で予定を絞る。
 * どちらのリストもキャッシュ削除では消えない（clearAppCache の対象外）。 */
const HIDDEN_CALS_KEY = 'pref_hidden_calendars';
const SHOWN_CALS_KEY = 'pref_shown_calendars';
let hiddenCals: string[] = [];
let shownCals: string[] = [];

async function readNameList(key: string): Promise<string[] | null> {
  try {
    const raw =
      Platform.OS === 'web'
        ? window.localStorage.getItem(key)
        : await SecureStore.getItemAsync(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    return null;
  }
}

function writeNameList(key: string, list: string[]): void {
  const raw = JSON.stringify(list);
  if (Platform.OS === 'web') {
    try {
      window.localStorage.setItem(key, raw);
    } catch {
      /* noop */
    }
    return;
  }
  SecureStore.setItemAsync(key, raw).catch(() => {});
}

export async function loadCalendarVisibility(): Promise<void> {
  const [h, s] = await Promise.all([
    readNameList(HIDDEN_CALS_KEY),
    readNameList(SHOWN_CALS_KEY),
  ]);
  if (h) hiddenCals = h;
  if (s) shownCals = s;
  if (h || s) notify();
}

export function setCalendarHidden(name: string, hidden: boolean): void {
  if (hidden) {
    hiddenCals = [...hiddenCals.filter((c) => c !== name), name];
    shownCals = shownCals.filter((c) => c !== name);
  } else {
    hiddenCals = hiddenCals.filter((c) => c !== name);
    shownCals = [...shownCals.filter((c) => c !== name), name];
  }
  notify();
  writeNameList(HIDDEN_CALS_KEY, hiddenCals);
  writeNameList(SHOWN_CALS_KEY, shownCals);
}

export function useHiddenCalendars(): string[] {
  return useSyncExternalStore(subscribe, () => hiddenCals);
}

export function useShownCalendars(): string[] {
  return useSyncExternalStore(subscribe, () => shownCals);
}

/** 共有カレンダーかどうか。Worker の shared があればそれを使い、無い
 * （古いキャッシュ応答）場合は href のID形式で補う（Worker と同じ規則:
 * UUID 形式でない = 共有されたカレンダー）。 */
const CAL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function calendarIsShared(c: {
  shared?: boolean;
  href?: string;
}): boolean {
  if (typeof c.shared === 'boolean') return c.shared;
  const seg = (c.href || '').split('/').filter(Boolean).pop() || '';
  return !CAL_UUID_RE.test(seg);
}

/** 実効的に非表示かどうか（既定規則 + 上書き） */
export function isCalendarHidden(
  cal: { name: string; shared?: boolean; href?: string },
  hidden: string[],
  shown: string[]
): boolean {
  if (hidden.includes(cal.name)) return true;
  return calendarIsShared(cal) && !shown.includes(cal.name);
}

/** 実効的に非表示なカレンダー名の一覧（予定の絞り込み用） */
export function effectiveHiddenNames(
  calendars: { name: string; shared?: boolean; href?: string }[],
  hidden: string[],
  shown: string[]
): string[] {
  return calendars
    .filter((c) => isCalendarHidden(c, hidden, shown))
    .map((c) => c.name);
}
