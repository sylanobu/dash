import { Platform } from 'react-native';
import { bgIntervalMinutes, prefEnabled } from './prefs';

/**
 * Phase 46: BG 定期チェック（プッシュ代替）の RN 側窓口。
 *
 * 実際の定期実行・差分検知・通知はネイティブ側
 * （DashBackgroundCheck.swift）が JS を起動せずに行う。
 * ここでは設定の反映（ON/OFF・間隔）と、設定画面用の
 * 最終確認時刻・通知履歴の読み出し、今すぐ確認の実行だけを担う。
 */

type LiveActivityModule =
  typeof import('../../modules/dash-live-activity/src/DashLiveActivityModule').default;

let modCache: LiveActivityModule | null | undefined;
function liveActivityModule(): LiveActivityModule | null {
  if (Platform.OS !== 'ios') return null;
  if (modCache !== undefined) return modCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    modCache = require('../../modules/dash-live-activity/src/DashLiveActivityModule')
      .default as LiveActivityModule;
  } catch {
    modCache = null;
  }
  return modCache;
}

/** 設定（ON/OFF・間隔）をネイティブ側へ反映し、BG リクエストを張り直す */
export function syncBackgroundCheckSettings(): void {
  const m = liveActivityModule();
  if (!m) return;
  try {
    m.setBackgroundCheckSettings(prefEnabled('bgCheck'), bgIntervalMinutes());
  } catch {
    /* noop */
  }
}

export interface BgNotifyHistoryEntry {
  at: number;
  title: string;
  body: string;
}

export interface BgCheckState {
  available: boolean;
  lastCheckedAt: number | null;
  history: BgNotifyHistoryEntry[];
  refreshStatus: 'available' | 'denied' | 'restricted' | 'unavailable';
}

export function getBackgroundCheckState(): BgCheckState {
  const m = liveActivityModule();
  if (!m) {
    return {
      available: false,
      lastCheckedAt: null,
      history: [],
      refreshStatus: 'unavailable',
    };
  }
  try {
    const last = m.getBackgroundCheckLastCheckedAt();
    let history: BgNotifyHistoryEntry[] = [];
    try {
      const parsed: unknown = JSON.parse(m.getBackgroundNotifyHistory() || '[]');
      if (Array.isArray(parsed)) {
        history = parsed
          .filter(
            (x): x is BgNotifyHistoryEntry =>
              !!x &&
              typeof x === 'object' &&
              typeof (x as BgNotifyHistoryEntry).at === 'number' &&
              typeof (x as BgNotifyHistoryEntry).title === 'string'
          )
          .map((x) => ({
            at: x.at,
            title: x.title,
            body: typeof x.body === 'string' ? x.body : '',
          }));
      }
    } catch {
      history = [];
    }
    const status = m.getBackgroundRefreshStatus();
    return {
      available: true,
      lastCheckedAt: last > 0 ? last : null,
      history,
      refreshStatus:
        status === 'denied' || status === 'restricted' ? status : 'available',
    };
  } catch {
    return {
      available: false,
      lastCheckedAt: null,
      history: [],
      refreshStatus: 'unavailable',
    };
  }
}

/** 設定画面の「今すぐ確認」: BG と同じチェックを前面で1回実行する */
export async function runBackgroundCheckNow(): Promise<{
  ok: boolean;
  notified: number;
}> {
  const m = liveActivityModule();
  if (!m) return { ok: false, notified: 0 };
  try {
    const raw = await m.runBackgroundCheckNow();
    const parsed = JSON.parse(raw || '{}') as {
      ok?: boolean;
      notified?: number;
    };
    return { ok: parsed.ok === true, notified: parsed.notified ?? 0 };
  } catch {
    return { ok: false, notified: 0 };
  }
}
