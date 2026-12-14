import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { fetchData, fetchMonth } from './api';
import {
  MorningNotifyState,
  NotifyPermission,
  morningBody,
  nextMorningPlan,
} from './morningNotifyPlan';
import { prefEnabled } from './prefs';

export type { MorningNotifyState, NotifyPermission };

/**
 * Phase 44: 朝のローカル通知（7:00「今日のタスク N件（目安 X）」）。
 *
 * - サーバープッシュは使わない（LiveContainer では拡張が動かないため）。
 *   前夜〜当日に翌朝分を 1 件だけ予約し、フォアグラウンド復帰・再同期・
 *   キュー送信後に張り直す（件数を最新化する）。
 * - 音は鳴らさない（Phase 18 でタイマー終了音を廃止した方針に合わせる）。
 * - expo-notifications は遅延 require + try/catch。使えない環境では
 *   静かに無効化する。
 */

type NotificationsModule = typeof import('expo-notifications');

let modCache: NotificationsModule | null | undefined;
function notifModule(): NotificationsModule | null {
  if (modCache !== undefined) return modCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    modCache = require('expo-notifications') as NotificationsModule;
  } catch {
    modCache = null;
  }
  return modCache;
}

const NOTIFY_ID = 'morning-tasks';
const ASKED_KEY = 'pref_morning_notify_asked';
const CHANNEL_ID = 'morning';

let state: MorningNotifyState = { permission: 'undetermined', nextFireAt: null };
const listeners = new Set<() => void>();

function emit(next: MorningNotifyState) {
  state = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useMorningNotifyState(): MorningNotifyState {
  return useSyncExternalStore(subscribe, () => state);
}

function toPermission(r: {
  granted: boolean;
  status: string;
}): NotifyPermission {
  if (r.granted) return 'granted';
  return r.status === 'denied' ? 'denied' : 'undetermined';
}

export async function getNotifyPermission(): Promise<NotifyPermission> {
  const m = notifModule();
  if (!m) return 'unavailable';
  try {
    const permission = toPermission(await m.getPermissionsAsync());
    emit({ ...state, permission });
    return permission;
  } catch {
    return 'unavailable';
  }
}

export async function requestNotifyPermission(): Promise<NotifyPermission> {
  const m = notifModule();
  if (!m) return 'unavailable';
  try {
    const permission = toPermission(await m.requestPermissionsAsync());
    emit({ ...state, permission });
    return permission;
  } catch {
    return 'unavailable';
  }
}

/** 起動時に一度だけ呼ぶ: ハンドラ設定＋Android チャンネル作成 */
export function installNotificationHandler(): void {
  const m = notifModule();
  if (!m) return;
  try {
    m.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
    });
    if (Platform.OS === 'android') {
      void m
        .setNotificationChannelAsync(CHANNEL_ID, {
          name: '朝の通知',
          importance: m.AndroidImportance.DEFAULT,
        })
        .catch(() => {});
    }
  } catch {
    /* 通知が使えなくてもアプリは続ける */
  }
}

/**
 * 初回だけ権限を聞く（設定 ON のまま未確認の場合）。
 * ログイン後の最初のフォアグラウンドで呼ぶ想定。
 */
export async function ensureMorningNotifyPermissionOnce(): Promise<void> {
  if (!prefEnabled('morningNotify')) return;
  const permission = await getNotifyPermission();
  if (permission !== 'undetermined') return;
  try {
    const asked = await AsyncStorage.getItem(ASKED_KEY);
    if (asked) return;
    await AsyncStorage.setItem(ASKED_KEY, '1');
  } catch {
    /* フラグが読めなければ聞かずに終える */
    return;
  }
  await requestNotifyPermission();
}

let morningRefreshSeq = 0;
let morningScheduledFireAt: number | null = null;

/** 次回 7:00 の通知を張り直す（件数は最新のタスクから数える） */
export async function refreshMorningNotification(): Promise<void> {
  const seq = ++morningRefreshSeq;
  const m = notifModule();
  if (!m) return;
  try {
    if (!prefEnabled('morningNotify')) {
      await m.cancelScheduledNotificationAsync(NOTIFY_ID).catch(() => {});
      morningScheduledFireAt = null;
      emit({ ...state, nextFireAt: null });
      return;
    }
    const permission = toPermission(await m.getPermissionsAsync());
    if (permission !== 'granted') {
      emit({ permission, nextFireAt: null });
      return;
    }
    const plan = nextMorningPlan(Date.now());
    let count = 0;
    let totalMin = 0;
    let fetched = false;
    try {
      if (plan.isToday) {
        const d = await fetchData();
        const ts = d.todayTasks.filter((t) => !t.done);
        count = ts.length;
        totalMin = ts.reduce((s, t) => s + (t.est || 0), 0);
        fetched = true;
      } else {
        const mo = await fetchMonth(plan.date.slice(0, 7));
        const ts = mo.tasks.filter(
          (t) => !t.done && (t.date || '').slice(0, 10) === plan.date
        );
        count = ts.length;
        totalMin = ts.reduce((s, t) => s + (t.est || 0), 0);
        fetched = true;
      }
    } catch {
      /* 取得失敗時は既存予約を維持する（0件文面で上書きしない） */
    }
    if (seq !== morningRefreshSeq) return; // 古い張り直しは捨てる
    if (!prefEnabled('morningNotify')) {
      await m.cancelScheduledNotificationAsync(NOTIFY_ID).catch(() => {});
      morningScheduledFireAt = null;
      emit({ ...state, nextFireAt: null });
      return;
    }
    if (
      !fetched &&
      morningScheduledFireAt != null &&
      morningScheduledFireAt > Date.now()
    ) {
      emit({ permission, nextFireAt: morningScheduledFireAt });
      return;
    }
    await m.cancelScheduledNotificationAsync(NOTIFY_ID).catch(() => {});
    await m.scheduleNotificationAsync({
      identifier: NOTIFY_ID,
      content: { title: 'しずく', body: morningBody(count, totalMin) },
      trigger: {
        type: m.SchedulableTriggerInputTypes.DATE,
        date: new Date(plan.fireAt),
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
    });
    morningScheduledFireAt = plan.fireAt;
    emit({ permission, nextFireAt: plan.fireAt });
  } catch {
    /* 通知の失敗でアプリを止めない */
  }
}
