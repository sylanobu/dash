import { Platform } from 'react-native';
import { DashData, fetchData, getApiToken } from './api';
import { API_BASE } from './config';
import { pendingOpenRecord, runMutation } from './offlineQueue';
import { prefEnabled } from './prefs';
import {
  getOpenRecord,
  setOpenRecordLocal,
  subscribeOpenRecord,
  syncOpenRecord,
} from './timerStore';
import { parsePendingActions, planFlush } from './widgetQueue';
import { WidgetSnapshot, buildWidgetSnapshot } from './widgetSnapshot';

/**
 * ウィジェット／Live Activity／バッジへの同期（Phase 45 + Phase 46）。
 *
 * - スナップショットは App Group UserDefaults へ書き、WidgetKit の
 *   タイムライン再読込を促す。App Group ID は署名で書き換えられる場合に
 *   備え、解決した ID とコード上の ID の両方へ書く。
 * - Phase 46: ウィジェット直接操作のため、認証（トークンと API 接続先）を
 *   App Group へ共有し、ウィジェット側が積んだ保留アクションを
 *   スナップショット書き込みの前に必ず流す（古いアプリ側データで
 *   ウィジェットの楽観表示を上書きしないため）。
 * - Live Activity はタイマー開始で開始、停止で終了。ウィジェット側が
 *   開始した Activity は材料名と開始時刻が一致すれば採用して更新する。
 * - バッジは今日の残りタスク数（設定「バッジ表示」既定 ON）。
 * - Web / Expo Go では全て静かに無効。
 */

const CODED_GROUP_ID = 'group.work.shirakatahidenobu.musedash';
const SNAPSHOT_KEY = 'dashWidgetSnapshot';
const AUTH_KEY = 'dashWidgetAuth';
const PENDING_KEY = 'dashWidgetPendingActions';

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
let activityStartMs = 0;
let started = false;
let writing = false;
let writeAgain = false;
let flushing: Promise<void> | null = null;

function groupIDs(): string[] {
  const ids = new Set<string>([CODED_GROUP_ID]);
  try {
    const resolved = liveActivityModule()?.getResolvedAppGroupID();
    if (resolved) ids.add(resolved);
  } catch {
    /* 解決できなければコード上の ID のみ */
  }
  return [...ids];
}

function writeGroupValue(key: string, json: string): void {
  const la = liveActivityModule();
  if (la) {
    try {
      la.setAppGroupValue(key, json);
      return;
    } catch {
      /* ExtensionStorage へ落とす */
    }
  }
  const Ctor = extensionStorageCtor();
  if (!Ctor) return;
  for (const id of groupIDs()) {
    try {
      new Ctor(id).set(key, json);
    } catch {
      /* 片方が失敗しても他方へ書く */
    }
  }
}

function readGroupValue(key: string): string | null {
  try {
    return liveActivityModule()?.getAppGroupValue(key) ?? null;
  } catch {
    return null;
  }
}

function removeGroupValue(key: string): void {
  try {
    liveActivityModule()?.removeAppGroupValue(key);
  } catch {
    /* noop */
  }
}

function reloadWidgets(): void {
  try {
    extensionStorageCtor()?.reloadWidget();
  } catch {
    /* 再読込の失敗は次回書き込みで回復する */
  }
}

/** ウィジェット拡張が API を呼ぶための認証を共有する（トークンは記録しない） */
function writeAuth(): void {
  const token = getApiToken();
  if (!token) return;
  writeGroupValue(
    AUTH_KEY,
    JSON.stringify({ token, apiBase: API_BASE, badge: prefEnabled('badge') })
  );
}

/**
 * ウィジェット側の保留アクションを offlineQueue へ流す。
 * runMutation がキューへ入れた分は offlineQueue が順序を保つため、
 * ここでは渡し終えたアクションを App Group キューから外す。
 * 恒久失敗（409 など）は落とす（サーバー真値への再同期で寄せる）。
 */
async function flushWidgetActions(): Promise<number> {
  if (flushing) {
    await flushing;
    return 0;
  }
  const run = (async (): Promise<number> => {
    const actions = parsePendingActions(readGroupValue(PENDING_KEY));
    if (actions.length === 0) return 0;
    const ops = planFlush(actions);
    const doneIds = new Set<string>();
    for (const op of ops) {
      try {
        await runMutation(op.kind, op.payload, op.label);
      } catch {
        /* 恒久失敗は落とす（再同期でサーバー真値へ寄せる） */
      }
      doneIds.add(op.actionId);
    }
    // 送信中にウィジェット側で増えた分を消さないよう読み直して差し引く
    const now = parsePendingActions(readGroupValue(PENDING_KEY));
    const rest = now.filter((a) => !doneIds.has(a.actionId));
    if (rest.length === 0) {
      removeGroupValue(PENDING_KEY);
    } else {
      writeGroupValue(PENDING_KEY, JSON.stringify(rest));
    }
    // オフラインで未送信のタイマー開始が残れば計測中表示を復元する
    const pending = pendingOpenRecord();
    if (pending && !getOpenRecord()) setOpenRecordLocal(pending);
    return ops.length;
  })();
  flushing = run.then(
    () => undefined,
    () => undefined
  );
  try {
    return await run;
  } finally {
    flushing = null;
  }
}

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
  if (writing) {
    writeAgain = true;
    return;
  }
  writing = true;
  try {
    // Phase 46: 保留アクションがある間は先に流して取り直す。
    // 古いアプリ側データでウィジェットの楽観表示を巻き戻さない。
    const flushed = await flushWidgetActions().catch(() => 0);
    if (flushed > 0) {
      try {
        lastData = await fetchData();
        syncOpenRecord(lastData.openRecord);
        const pending = pendingOpenRecord();
        if (pending && !getOpenRecord()) setOpenRecordLocal(pending);
      } catch {
        /* 取得できなければ最後の既知データで書く */
      }
    }
    const snap = buildWidgetSnapshot(lastData, getOpenRecord(), Date.now());
    writeAuth();
    writeGroupValue(SNAPSHOT_KEY, JSON.stringify(snap));
    reloadWidgets();
    await syncBadge(snap);
    await syncLiveActivity(snap);
  } catch {
    /* ウィジェット同期の失敗でアプリを止めない */
  } finally {
    writing = false;
    if (writeAgain) {
      writeAgain = false;
      void writeSnapshot();
    }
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
    const state = await ensureBadgePermission();
    if (state !== 'ok') return;
    await m.setBadgeCountAsync(snap.remainingCount);
  } catch {
    /* バッジの失敗は無視する */
  }
}

/** バッジ表示に必要な通知許可の状態（Phase 46: 設定画面の案内表示用） */
export type BadgePermissionState =
  | 'ok'
  | 'denied'
  | 'badgeOff'
  | 'undetermined'
  | 'unavailable';

export async function getBadgePermissionState(): Promise<BadgePermissionState> {
  if (Platform.OS !== 'ios') return 'unavailable';
  const m = notifModule();
  if (!m) return 'unavailable';
  try {
    const perm = await m.getPermissionsAsync();
    if (!perm.granted) {
      return perm.status === 'denied' ? 'denied' : 'undetermined';
    }
    // 通知自体は許可でも iOS 設定でバッジだけオフの場合がある
    if (perm.ios && perm.ios.allowsBadge === false) return 'badgeOff';
    return 'ok';
  } catch {
    return 'unavailable';
  }
}

let badgePermRequested = false;

/**
 * バッジが有効で許可が未確認なら一度だけ許可を求める。
 * バッジ既定 ON でも朝の通知の許可要求とは独立に聞く（Phase 46）。
 */
export async function ensureBadgePermission(): Promise<BadgePermissionState> {
  const state = await getBadgePermissionState();
  if (state !== 'undetermined' || badgePermRequested) return state;
  badgePermRequested = true;
  const m = notifModule();
  if (!m) return 'unavailable';
  try {
    await m.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: false },
    });
  } catch {
    return 'unavailable';
  }
  return getBadgePermissionState();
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
      activityStartMs = 0;
      return;
    }
    const startEpochMs = t.state === 'running' ? t.startEpochMs : Date.now();
    const accumulated = t.accumulatedSeconds;
    const taskId = t.taskId ?? '';
    // ウィジェット側が開始した Activity は材料名と開始時刻が合えば採用する
    if (!activityId && la.getTimerActivityCount() > 0) {
      const mat = la.getTimerActivityMaterial();
      const start = la.getTimerActivityStartEpochMs();
      if (mat === t.materialName && Math.abs(start - startEpochMs) < 5000) {
        activityId = 'adopted';
        activityMaterial = mat;
        activityStartMs = start;
      }
    }
    if (
      !activityId ||
      activityMaterial !== t.materialName ||
      Math.abs(activityStartMs - startEpochMs) >= 5000
    ) {
      activityId = await la.startTimerActivity(
        t.materialName,
        startEpochMs,
        accumulated,
        snap.remainingCount,
        snap.doneMinutes,
        snap.totalMinutes,
        taskId
      );
      activityMaterial = t.materialName;
      activityStartMs = startEpochMs;
      return;
    }
    const ok = await la.updateTimerActivity(
      t.state === 'paused',
      startEpochMs,
      accumulated,
      snap.remainingCount,
      snap.doneMinutes,
      snap.totalMinutes,
      taskId
    );
    if (!ok) {
      activityId = await la.startTimerActivity(
        t.materialName,
        startEpochMs,
        accumulated,
        snap.remainingCount,
        snap.doneMinutes,
        snap.totalMinutes,
        taskId
      );
      activityMaterial = t.materialName;
      activityStartMs = startEpochMs;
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
 * 保留アクションを流してから最新データを取り直し、スナップショットと
 * Live Activity を寄せる（アプリ終了中に残った Activity の整合もここで行う）。
 */
export async function syncWidgetNow(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  await flushWidgetActions().catch(() => 0);
  try {
    lastData = await fetchData();
    syncOpenRecord(lastData.openRecord);
    const pending = pendingOpenRecord();
    if (pending && !getOpenRecord()) setOpenRecordLocal(pending);
  } catch {
    /* 取得できなければ最後の既知データで書く */
  }
  await writeSnapshot();
}

/** ログアウト時に呼ぶ: ウィジェットへ残りタスク・認証・保留アクションを残さない */
export async function clearWidgetSnapshot(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  lastData = null;
  try {
    const snap = buildWidgetSnapshot(null, null, Date.now());
    writeGroupValue(SNAPSHOT_KEY, JSON.stringify(snap));
    removeGroupValue(AUTH_KEY);
    removeGroupValue(PENDING_KEY);
    reloadWidgets();
    await syncBadge(snap);
    await syncLiveActivity(snap);
  } catch {
    /* noop */
  }
}
