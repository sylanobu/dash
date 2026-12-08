import type { DashData } from './api';
import type { DeadlineNotifyState } from './deadlineNotifyPlan';

/**
 * Phase 46: Web では締切リマインダーは使えない（アプリ版のみ）。
 * deadlineNotify.ts と同じ形のスタブ。
 */

export type { DeadlineNotifyState };

const STATE: DeadlineNotifyState = {
  permission: 'unavailable',
  nextFireAt: null,
  scheduledCount: 0,
};

export function useDeadlineNotifyState(): DeadlineNotifyState {
  return STATE;
}

export async function cancelAllDeadlineNotifications(): Promise<void> {}

export async function ensureDeadlineNotifyPermissionOnce(): Promise<void> {}

export async function refreshDeadlineNotifications(_opts?: {
  data?: DashData | null;
  force?: boolean;
}): Promise<void> {}

export function scheduleDeadlineRefresh(_data: DashData): void {}
