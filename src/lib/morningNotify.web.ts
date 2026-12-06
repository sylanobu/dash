import type {
  MorningNotifyState,
  NotifyPermission,
} from './morningNotifyPlan';

/**
 * Phase 44: Web では朝の通知は使えない（アプリ版のみ）。
 * morningNotify.ts と同じ形のスタブ。
 */

export type { MorningNotifyState, NotifyPermission };

const STATE: MorningNotifyState = {
  permission: 'unavailable',
  nextFireAt: null,
};

export function useMorningNotifyState(): MorningNotifyState {
  return STATE;
}

export async function getNotifyPermission(): Promise<NotifyPermission> {
  return 'unavailable';
}

export async function requestNotifyPermission(): Promise<NotifyPermission> {
  return 'unavailable';
}

export function installNotificationHandler(): void {}

export async function ensureMorningNotifyPermissionOnce(): Promise<void> {}

export async function refreshMorningNotification(): Promise<void> {}
