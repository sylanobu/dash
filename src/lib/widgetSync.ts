import { Platform } from 'react-native';
import { DashData, fetchData } from './api';
import { prefEnabled } from './prefs';
import { getOpenRecord, subscribeOpenRecord } from './timerStore';
import { WidgetSnapshot, buildWidgetSnapshot } from './widgetSnapshot';

/**
 * Phase 45: ウィジェット／Live Activity／バッジへの同期。
 *
 * - スナップショットは App Group UserDefaults へ書き、WidgetKit の
 *   タイムライン再読込を促す。App Group ID は署名で書き換えられる場合に
 *   備え、ネイティブモジュールがプロファイルから解決した ID と
 *   コード上の ID の両方へ書く（ウィジェット側も両方を読む）。
 * - Live Activity はタイマー開始で開始、停止で終了。進捗数字は
 *   スナップショット書き込みのたびに更新する。経過時間は
 *   ウィジェット側の timerInterval が自動更新する。
 * - バッジは今日の残りタスク数（設定「バッジ表示」既定 ON）。
 * - Web / Expo Go では全て静かに無効（ネイティブモジュールは遅延
 *   require + try/catch。morningNotify と同じ流儀）。
 */

const CODED_GROUP_ID = 'group.work.shirakatahidenobu.musedash';
const SNAPSHOT_KEY = 'dashWidgetSnapshot';

type ExtensionStorageCtor = new (appGroup: string) => {
  set(key: string, value?: string): void;
};
type LiveActivityModule =
  typeof import('../../modules/dash-live-activity/src/DashLiveActivityModule').default;
type NotificationsModule = typeof import('expo-notifications');

let extCtorCache: (ExtensionStorageCtor & { reloadWidget(name?: string): void }) | null | undefined;
function extensionStorageCtor() {
  if (extCtorCache !== undefined) return extCtorCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    extCtorCache = require('@bacons/apple-targets').ExtensionStorage;
  } catch {
    extCtorCache = null;
  }
  return extCtorCache;
}

let laCache: LiveActivityModule | null | undefined;
function liveActivityModule(): LiveActivityModule | null {
  if (laCache !== undefined) return laCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    laCache = require('../../modules/dash-live-activity/src/DashLiveActivityModule').default;
  } catch {
    laCache = null;
  }
  return laCache ?? null;
}

let notifCache: NotificationsModule | null | undefined;
function notifModule(): NotificationsModule | null {
  if (notifCache !== undefined) return notifCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    notifCache = require('expo-notifications') as NotificationsModule;
  } catch {
    notifCache = null;
  }
  return notifCache;
}

let lastData: DashData | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;
let activityId: string | null = null;
let activityMaterial: string | null = null;
let started = false;

/** 画面が取得・更新した DashData を受け取る（ホーム／課題の data 変化で呼ぶ） */
export function noteDashData(d: DashData): void {
  lastData = d;
  scheduleWrite();
}

function scheduleWrite(): void {
  if (Platform.OS !== 'ios') return;
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void writeSnapshot();
  }, 250);
}

async function writeSnapshot(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  try {
    const snap = buildWidgetSnapshot(lastData, getOpenRecord(), Date.now());
    const json = JSON.stringify(snap);
    const Ctor = extensionStorageCtor();
    if (Ctor) {
      const ids = new Set<string>([CODED_GROUP_ID]);
      try {
        const resolved = liveActivityModule()?.getResolvedAppGroupID();
        if (resolved) ids.add(resolved);
      } catch {
        /* 解決できなければコード上の ID のみ */
      }
      for (const id of ids) {
        try {
          new Ctor(id).set(SNAPSHOT_KEY, json);
        } catch {
          /* 片方が失敗しても他方へ書く */
        }
      }
      try {
        Ctor.reloadWidget();
      } catch {
        /* 再読込の失敗は次回書き込みで回復する */
      }
    }
    await syncBadge(snap);
    await syncLiveActivity(snap);
  } catch {
    /* ウィジェット同期の失敗でアプリを止めない */
  }
}

async function syncBadge(snap: WidgetSnapshot): Promise<void> {
  const m = notifModule();
  if (!m) return;
  try {
    if (!prefEnabled('badge')) {
      await m.setBadgeCountAsync(0);
      return;
    }
    const perm = await m.getPermissionsAsync();
    if (!perm.granted) return;
    await m.setBadgeCountAsync(snap.remainingCount);
  } catch {
    /* バッジの失敗は無視する */
  }
}

async function syncLiveActivity(snap: WidgetSnapshot): Promise<void> {
  const la = liveActivityModule();
  if (!la) return;
  try {
    if (!la.areLiveActivitiesEnabled()) return;
    const t = snap.timer;
    if (t.state === 'idle') {
      if (activityId || la.getTimerActivityCount() > 0) {
        await la.endTimerActivity();
      }
      activityId = null;
      activityMaterial = null;
      return;
    }
    const startEpochMs = t.state === 'running' ? t.startEpochMs : Date.now();
    const accumulated = t.accumulatedSeconds;
    if (!activityId || activityMaterial !== t.materialName) {
      activityId = await la.startTimerActivity(
        t.materialName,
        startEpochMs,
        accumulated,
        snap.remainingCount,
        snap.doneMinutes,
        snap.totalMinutes
      );
      activityMaterial = t.materialName;
      return;
    }
    const ok = await la.updateTimerActivity(
      t.state === 'paused',
      startEpochMs,
      accumulated,
      snap.remainingCount,
      snap.doneMinutes,
      snap.totalMinutes
    );
    if (!ok) {
      activityId = await la.startTimerActivity(
        t.materialName,
        startEpochMs,
        accumulated,
        snap.remainingCount,
        snap.doneMinutes,
        snap.totalMinutes
      );
    }
  } catch {
    /* Live Activity の失敗は無視する */
  }
}

/** 起動時に一度だけ呼ぶ: タイマー変化への追従を開始する */
export function initWidgetSync(): void {
  if (started || Platform.OS !== 'ios') return;
  started = true;
  subscribeOpenRecord(() => {
    void writeSnapshot();
  });
}

/**
 * フォアグラウンド復帰・再同期後・バッジ設定変更時に呼ぶ:
 * 最新データを取り直してスナップショットと Live Activity を寄せる
 * （アプリ終了中に残った Activity の整合もここで行う）。
 */
export async function syncWidgetNow(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  try {
    lastData = await fetchData();
  } catch {
    /* 取得できなければ最後の既知データで書く */
  }
  await writeSnapshot();
}

/** ログアウト時に呼ぶ: ウィジェットへ残りタスクを残さない */
export async function clearWidgetSnapshot(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  lastData = null;
  try {
    const snap = buildWidgetSnapshot(null, null, Date.now());
    const json = JSON.stringify(snap);
    const Ctor = extensionStorageCtor();
    if (Ctor) {
      const ids = new Set<string>([CODED_GROUP_ID]);
      try {
        const resolved = liveActivityModule()?.getResolvedAppGroupID();
        if (resolved) ids.add(resolved);
      } catch {
        /* noop */
      }
      for (const id of ids) {
        try {
          new Ctor(id).set(SNAPSHOT_KEY, json);
        } catch {
          /* noop */
        }
      }
      try {
        Ctor.reloadWidget();
      } catch {
        /* noop */
      }
    }
    await syncBadge(snap);
    await syncLiveActivity(snap);
  } catch {
    /* noop */
  }
}
