import { useSyncExternalStore } from 'react';
import { CalResponse, fetchCalendar } from './api';
import {
  EventKitPermission,
  fetchEventKitCalendar,
  getEventKitPermission,
  requestEventKitPermission,
} from './eventKit';
import { prefEnabled, setPref } from './prefs';

/**
 * Phase 44: カレンダーデータの取得元スイッチ。
 *
 * - 既定は Worker CalDAV 経路（Web / Expo Go / 権限なし）。
 * - 設定「端末カレンダー連携」が ON かつ EventKit 権限が granted の
 *   ネイティブ実行時だけ EventKit 経路になる。
 * - 取得は calStore がこのモジュールの fetchCalendarRouted を通すため、
 *   画面・時間割側の変更は不要。書き込みの振り分けは calendarApi が担う。
 */

export type CalSource = 'worker' | 'eventkit';

export interface CalSourceState {
  source: CalSource;
  /** EventKit 権限の現在値（未確認は 'undetermined'、Web/Expo Go は 'unavailable'） */
  permission: EventKitPermission;
  /** 起動時の解決が済んだか */
  resolved: boolean;
}

let state: CalSourceState = {
  source: 'worker',
  permission: 'undetermined',
  resolved: false,
};
const listeners = new Set<() => void>();

function emit(next: CalSourceState) {
  state = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useCalSource(): CalSourceState {
  return useSyncExternalStore(subscribe, () => state);
}

export function getCalSource(): CalSource {
  return state.source;
}

export function fetchCalendarRouted(
  from: string,
  to: string
): Promise<CalResponse> {
  return state.source === 'eventkit'
    ? fetchEventKitCalendar(from, to)
    : fetchCalendar(from, to);
}

/**
 * 起動時に取得元を解決する（prefs 読み込み後に呼ぶ）。
 * 戻り値は解決後の取得元。キャッシュの取得元と食い違う場合は
 * 呼び出し側（calStore）がキャッシュを破棄して取り直す。
 */
export async function initCalSource(): Promise<CalSource> {
  // 設定画面の状態表示のため、トグル OFF でも権限（利用可否）は確認する
  const permission = await getEventKitPermission();
  if (!prefEnabled('eventKit')) {
    emit({ source: 'worker', permission, resolved: true });
    return 'worker';
  }
  const source: CalSource = permission === 'granted' ? 'eventkit' : 'worker';
  emit({ source, permission, resolved: true });
  return source;
}

/**
 * 設定トグルから取得元を切り替える。
 * ON のときは権限を要求し、granted のときだけ EventKit へ切り替える。
 * 取得元の変更時は onSwitched（calStore のキャッシュ破棄＋再取得）を呼ぶ。
 */
export async function setEventKitEnabled(
  on: boolean,
  onSwitched: () => void
): Promise<{ ok: boolean; permission: EventKitPermission }> {
  if (!on) {
    setPref('eventKit', false);
    const changed = state.source !== 'worker';
    emit({ ...state, source: 'worker', resolved: true });
    if (changed) onSwitched();
    return { ok: true, permission: state.permission };
  }
  const permission = await requestEventKitPermission();
  if (permission !== 'granted') {
    emit({ ...state, permission, resolved: true });
    return { ok: false, permission };
  }
  setPref('eventKit', true);
  const changed = state.source !== 'eventkit';
  emit({ source: 'eventkit', permission, resolved: true });
  if (changed) onSwitched();
  return { ok: true, permission };
}
