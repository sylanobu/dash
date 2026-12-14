import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { DashData, MonthResponse, fetchData, fetchMonth } from './api';
import {
  DeadlineNotifyState,
  addDaysYmd,
  deadlineNotificationPlan,
  jstYmd,
} from './deadlineNotifyPlan';
import { getNotifyPermission, requestNotifyPermission } from './morningNotify';
import { prefEnabled } from './prefs';

export type { DeadlineNotifyState };

/**
 * Phase 46: 締切リマインダー（提出前日 7:00 のローカル通知）。
 *
 * - サーバープッシュは使わない。データ更新・フォアグラウンド復帰・
 *   再同期のたびに dash-deadline-* を全て取り消して張り直すため、
 *   完了した課題の通知は自動で消える。
 * - 対象データは /api/data（課題は締切つきで全件返る）と、今後14日を
 *   覆う月の /api/month（実施日タスクの締切も拾う）。Worker の
 *   taskRow は両ペイロードとも due（締切日）を返す。
 * - 月データは10分キャッシュし、計画が前回と同じなら張り直さない。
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

const ID_PREFIX = 'dash-deadline-';
const ASKED_KEY = 'pref_deadline_notify_asked';
const CHANNEL_ID = 'deadline';
const MONTH_TTL_MS = 10 * 60000;

let state: DeadlineNotifyState = {
  permission: 'undetermined',
  nextFireAt: null,
  scheduledCount: 0,
};
const listeners = new Set<() => void>();

function emit(next: DeadlineNotifyState) {
  state = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useDeadlineNotifyState(): DeadlineNotifyState {
  return useSyncExternalStore(subscribe, () => state);
}

const monthCache = new Map<string, { at: number; data: MonthResponse }>();
let lastPlanSignature = '';
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshing: Promise<void> | null = null;

async function monthFor(ym: string, force: boolean): Promise<MonthResponse | null> {
  const hit = monthCache.get(ym);
  if (!force && hit && Date.now() - hit.at < MONTH_TTL_MS) return hit.data;
  try {
    const data = await fetchMonth(ym);
    monthCache.set(ym, { at: Date.now(), data });
    return data;
  } catch {
    return hit?.data ?? null;
  }
}

async function cancelDeadlineNotifications(
  m: NotificationsModule
): Promise<void> {
  try {
    const scheduled = await m.getAllScheduledNotificationsAsync();
    await Promise.all(
      scheduled
        .filter((n) => n.identifier.startsWith(ID_PREFIX))
        .map((n) => m.cancelScheduledNotificationAsync(n.identifier).catch(() => {}))
    );
  } catch {
    /* 取り消し失敗は次回張り直しで回復する */
  }
}

/** 締切リマインダーを全て取り消す（ログアウト時など） */
export async function cancelAllDeadlineNotifications(): Promise<void> {
  const m = notifModule();
  if (!m) return;
  await cancelDeadlineNotifications(m);
  lastPlanSignature = '';
  emit({ ...state, nextFireAt: null, scheduledCount: 0 });
}

/**
 * 初回だけ権限を聞く（設定 ON のまま未確認の場合）。
 * ログイン後の最初のフォアグラウンドで呼ぶ想定。
 */
export async function ensureDeadlineNotifyPermissionOnce(): Promise<void> {
  if (!prefEnabled('deadlineNotify')) return;
  const permission = await getNotifyPermission();
  if (permission !== 'undetermined') return;
  try {
    const asked = await AsyncStorage.getItem(ASKED_KEY);
    if (asked) return;
    await AsyncStorage.setItem(ASKED_KEY, '1');
  } catch {
    return;
  }
  await requestNotifyPermission();
}

export interface DeadlineRefreshOptions {
  /** 取得済みの DashData（渡せば /api/data を取り直さない） */
  data?: DashData | null;
  /** 月キャッシュを無視して取り直す（再同期時） */
  force?: boolean;
}

/** 締切リマインダーを張り直す（データ更新・復帰・再同期で呼ぶ） */
let pendingRefreshOpts: DeadlineRefreshOptions | null = null;

export function refreshDeadlineNotifications(
  opts: DeadlineRefreshOptions = {}
): Promise<void> {
  if (refreshing) {
    // 飛行中の張り直しがある場合、最新要求を1回分だけ後で実行する
    // （トグルOFFや新しいデータが捨てられないように）
    pendingRefreshOpts = opts;
    return refreshing;
  }
  const run = (async () => {
    const m = notifModule();
    if (!m) return;
    try {
      if (!prefEnabled('deadlineNotify')) {
        await cancelDeadlineNotifications(m);
        lastPlanSignature = '';
        emit({ ...state, nextFireAt: null, scheduledCount: 0 });
        return;
      }
      const permission = await getNotifyPermission();
      if (permission !== 'granted') {
        await cancelDeadlineNotifications(m);
        lastPlanSignature = '';
        emit({ permission, nextFireAt: null, scheduledCount: 0 });
        return;
      }
      const nowMs = Date.now();
      const today = jstYmd(nowMs);
      const yms = [today.slice(0, 7)];
      const lastYm = addDaysYmd(today, 14).slice(0, 7);
      if (lastYm !== yms[0]) yms.push(lastYm);
      const [data, ...months] = await Promise.all([
        opts.data ? Promise.resolve(opts.data) : fetchData().catch(() => null),
        ...yms.map((ym) => monthFor(ym, opts.force === true)),
      ]);
      if (!data && months.every((mo) => !mo)) {
        // 取得失敗時は既存予約を維持する（一時的な通信失敗で
        // 締切通知を全て消さない）
        return;
      }
      // 月データの古い done を /api/data の新しい状態で上書きする（id 単位）
      const byId = new Map<string, { id: string; title: string; done: boolean; due: string | null }>();
      for (const mo of months) {
        if (!mo) continue;
        for (const t of [...mo.tasks, ...mo.kadai]) byId.set(t.id, t);
      }
      if (data) {
        for (const t of [...data.todayTasks, ...data.kadai]) byId.set(t.id, t);
      }
      const plan = deadlineNotificationPlan([...byId.values()], nowMs);
      // 60秒後発火の特例は fireAt が毎回ずれるため署名に入れない。
      // 入れると張り直しのたびに先送りされ、発火後も重複する
      const signature = JSON.stringify(
        plan.map((p) => [
          p.identifier,
          p.fireAt - nowMs <= 120000 ? 'soon' : p.fireAt,
          p.body,
        ])
      );
      if (signature === lastPlanSignature) {
        emit({
          permission,
          nextFireAt: plan[0]?.fireAt ?? null,
          scheduledCount: plan.length,
        });
        return;
      }
      await cancelDeadlineNotifications(m);
      if (Platform.OS === 'android') {
        await m
          .setNotificationChannelAsync(CHANNEL_ID, {
            name: '締切リマインダー',
            importance: m.AndroidImportance.DEFAULT,
          })
          .catch(() => {});
      }
      for (const item of plan) {
        await m.scheduleNotificationAsync({
          identifier: item.identifier,
          content: { title: item.title, body: item.body },
          trigger: {
            type: m.SchedulableTriggerInputTypes.DATE,
            date: new Date(item.fireAt),
            ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
          },
        });
      }
      lastPlanSignature = signature;
      emit({
        permission,
        nextFireAt: plan[0]?.fireAt ?? null,
        scheduledCount: plan.length,
      });
    } catch {
      /* 通知の失敗でアプリを止めない */
    }
  })();
  refreshing = run.finally(() => {
    refreshing = null;
    if (pendingRefreshOpts) {
      const next = pendingRefreshOpts;
      pendingRefreshOpts = null;
      void refreshDeadlineNotifications(next);
    }
  });
  return refreshing;
}

/** データ変化に追従する遅延張り直し（連続変化を1回にまとめる） */
export function scheduleDeadlineRefresh(data: DashData): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void refreshDeadlineNotifications({ data });
  }, 800);
}
