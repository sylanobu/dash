import { Platform } from 'react-native';
import { DashData, fetchData, get, getApiToken, post } from './api';
import { getCalData, refreshCalWeek, subscribeCalData } from './calStore';
import { API_BASE } from './config';
import { mondayOf, taskTodayJst, todayJst } from './date';
import { scheduleDeadlineRefresh } from './deadlineNotify';
import {
  applyPendingToData,
  pendingOpenRecord,
  resolveRecordId,
  runMutation,
} from './offlineQueue';
import {
  applyServerWidgetSettings,
  effectiveHiddenNames,
  examCountdown,
  examList,
  examListWasStored,
  hiddenCalendarsNow,
  prefEnabled,
  shownCalendarsNow,
} from './prefs';
import {
  clearTimerSession,
  getLastLocalTimerChangeAtMs,
  getOpenRecord,
  getTimerSession,
  isRecordStopped,
  noteRecordStopped,
  setOpenRecordLocal,
  setTimerSession,
  subscribeOpenRecord,
  syncOpenRecord,
} from './timerStore';
import { TimerSession } from './timerSessionPlan';
import {
  WidgetPendingAction,
  applyWidgetPendingToggles as applyTogglesToList,
  parsePendingActions,
  planFlushDetailed,
} from './widgetQueue';
import {
  WidgetEventSnap,
  WidgetSnapshot,
  WidgetTimerSnap,
  addDaysYmd,
  buildEventsForDay,
  buildWidgetSnapshot,
} from './widgetSnapshot';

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
const OPEN_ADD_KEY = 'dashOpenAddTask';
/** ウィジェット側が書く診断（解決ID・読込結果）。次回 .ipa のウィジェットが書く */
const WIDGET_DIAG_KEY = 'dashWidgetDiag';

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
    const ctor = require('@bacons/apple-targets').ExtensionStorage;
    if (typeof ctor !== 'function') {
      extCtorCache = null;
      return extCtorCache;
    }
    // ネイティブ側が無いランタイム（Expo Go 等）では生成時に落ちる
    // 場合があるため、ここで一度だけ生成できるか確かめる。
    new ctor(CODED_GROUP_ID);
    extCtorCache = ctor;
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

/** ExtensionStorage のネイティブモジュールが実在するか（JS フォールバックは無言で何もしない） */
function extensionStorageNativePresent(): boolean {
  try {
    const g = globalThis as { expo?: { modules?: Record<string, unknown> } };
    return !!g.expo?.modules?.ExtensionStorage;
  } catch {
    return false;
  }
}

/** 直近のスナップショット書き込み結果（設定画面の診断表示用） */
export interface WidgetWriteDiag {
  /** 最終書き込み時刻 epoch ms（未書き込みは null） */
  atMs: number | null;
  /** 書き込んだスナップショットの日付 */
  snapshotDate: string | null;
  /** 書き込み直後の読み戻しで同じ updatedAt が読めたか */
  readBackOk: boolean | null;
  /** 読み戻しで読めた updatedAt epoch ms */
  readBackAtMs: number | null;
  /** リロード経路が存在したか（ネイティブ関数 or ExtensionStorage） */
  reloadPresent: boolean;
}

let lastWriteDiag: WidgetWriteDiag = {
  atMs: null,
  snapshotDate: null,
  readBackOk: null,
  readBackAtMs: null,
  reloadPresent: false,
};

function reloadWidgets(): boolean {
  let present = false;
  try {
    // 次回 .ipa 以降: DashLiveActivityModule の reloadWidgetTimelines を優先する
    const la = liveActivityModule() as
      | (LiveActivityModule & { reloadWidgetTimelines?: () => void })
      | null;
    if (la && typeof la.reloadWidgetTimelines === 'function') {
      la.reloadWidgetTimelines();
      present = true;
    }
  } catch {
    /* ExtensionStorage へ落とす */
  }
  try {
    if (extensionStorageNativePresent()) {
      extensionStorageCtor()?.reloadWidget();
      present = true;
    }
  } catch {
    /* 再読込の失敗は次回書き込みで回復する */
  }
  return present;
}

/** 書き込んだスナップショットを読み戻して一致を確かめる（失敗は診断に残す） */
function verifySnapshotWrite(snap: WidgetSnapshot): void {
  let readBackAtMs: number | null = null;
  try {
    const json = readGroupValue(SNAPSHOT_KEY);
    if (json) {
      const parsed = JSON.parse(json) as WidgetSnapshot;
      readBackAtMs = parsed.updatedAtEpochMs ?? null;
    }
  } catch {
    readBackAtMs = null;
  }
  const ok = readBackAtMs === snap.updatedAtEpochMs;
  if (!ok) {
    // ネイティブ経路で届いていない可能性があるため、ExtensionStorage で
    // 全候補へ書き直してからもう一度確かめる
    try {
      const Ctor = extensionStorageCtor();
      if (Ctor) {
        for (const id of groupIDs()) {
          try {
            new Ctor(id).set(SNAPSHOT_KEY, JSON.stringify(snap));
          } catch {
            /* 片方が失敗しても他方へ書く */
          }
        }
        const json = readGroupValue(SNAPSHOT_KEY);
        if (json) {
          const parsed = JSON.parse(json) as WidgetSnapshot;
          readBackAtMs = parsed.updatedAtEpochMs ?? null;
        }
      }
    } catch {
      /* 診断に失敗として残る */
    }
  }
  lastWriteDiag = {
    atMs: Date.now(),
    snapshotDate: snap.date,
    readBackOk: readBackAtMs === snap.updatedAtEpochMs,
    readBackAtMs,
    reloadPresent: lastWriteDiag.reloadPresent,
  };
}

/** ウィジェット拡張が API を呼ぶための認証を共有する（トークンは記録しない） */
function writeAuth(): void {
  const token = getApiToken();
  if (!token) return;
  writeGroupValue(
    AUTH_KEY,
    JSON.stringify({
      token,
      apiBase: API_BASE,
      badge: prefEnabled('badge'),
      timerStartNotify: prefEnabled('timerStartNotify'),
    })
  );
}

/**
 * ウィジェット側が書いたスナップショットのタイマー状態を
 * アプリのセッションへ取り込む（一時停止・再開・終了の反映）。
 * スナップショットがセッションより新しい場合だけ取り込む。
 */
/** 直近に自分が書いたスナップショットの updatedAt（自己適用ループ防止） */
let lastWrittenSnapshotAtMs = 0;

function applySnapshotTimer(): boolean {
  const json = readGroupValue(SNAPSHOT_KEY);
  if (!json) return false;
  let snap: WidgetSnapshot;
  try {
    snap = JSON.parse(json) as WidgetSnapshot;
  } catch {
    return false;
  }
  // 日付は今日か前日まで許す。ウィジェットで2:59に停止し、3時を
  // 跨いでアプリを開くと、スナップショット日付が前日になって
  // idle が取り込まれず、復元セッションが計測中のまま残るため。
  // 古いスナップショットは下の新旧ガード（最終書き込み・ローカル
  // 操作・セッション更新時刻）で弾く。
  const snapToday = taskTodayJst();
  if (!snap || (snap.date !== snapToday && snap.date !== addDaysYmd(snapToday, -1)))
    return false;
  // 自分が書いたスナップショットは取り込み直さない（適用→再書き込み→
  // 再適用の同期ループで描画が暴走し、ErrorBoundary に至るため）
  if (
    typeof snap.updatedAtEpochMs === 'number' &&
    snap.updatedAtEpochMs <= lastWrittenSnapshotAtMs
  )
    return false;
  // ローカルのタイマー操作（開始・終了）より古いスナップショットは
  // 取り込まない。ウィジェット側が書き直した計測中スナップショットが
  // アプリの停止より古い場合に、停止直後の計測表示が復活するのを防ぐ。
  if (
    typeof snap.updatedAtEpochMs === 'number' &&
    snap.updatedAtEpochMs <= getLastLocalTimerChangeAtMs()
  )
    return false;
  const session = getTimerSession();
  if (session && snap.updatedAtEpochMs <= session.updatedAtMs) return false;
  const rawTimer = (snap as { timer?: unknown }).timer;
  if (!rawTimer || typeof rawTimer !== 'object') return false;
  // Swift 側・旧形式のスナップショットでも表示側の前提（文字列・有限の
  // 数値）を壊さないよう、タイマー状態を正規化してから取り込む
  const rt = rawTimer as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const nowForNorm = Date.now();
  const t: WidgetTimerSnap =
    rt.state === 'idle'
      ? { state: 'idle' }
      : {
          state: rt.state === 'paused' ? 'paused' : 'running',
          materialName: str(rt.materialName) || str(rt.material) || str(rt.name),
          name: str(rt.name),
          materialId: typeof rt.materialId === 'string' ? rt.materialId : null,
          // タスク自体が教材（教材 ID＝タスク ID）のとき教材名はタスク名。
          // スナップショット側は表示の重複回避で空にしているため復元する。
          // 旧ウィジェットが親名を書いた場合もタスク名へ寄せる
          material:
            typeof rt.materialId === 'string' &&
            typeof rt.taskId === 'string' &&
            rt.materialId === rt.taskId
              ? str(rt.name)
              : str(rt.material),
          subject: str(rt.subject),
          segmentStartedAtEpochMs: num(
            rt.segmentStartedAtEpochMs ?? rt.startEpochMs,
            nowForNorm
          ),
          accumulatedMs: num(
            rt.accumulatedMs ??
              (typeof rt.accumulatedSeconds === 'number'
                ? rt.accumulatedSeconds * 1000
                : undefined),
            0
          ),
          ...(rt.state === 'paused'
            ? { pausedAtEpochMs: num(rt.pausedAtEpochMs, nowForNorm) }
            : {}),
          startEpochMs: num(rt.startEpochMs ?? rt.segmentStartedAtEpochMs, nowForNorm),
          accumulatedSeconds: num(rt.accumulatedSeconds, 0),
          recordId:
            typeof rt.recordId === 'string' && rt.recordId
              ? rt.recordId
              : `temp-snap-${nowForNorm}`,
          ...(typeof rt.taskId === 'string' && rt.taskId
            ? { taskId: rt.taskId }
            : {}),
        } as WidgetTimerSnap;
  if (t.state === 'paused') {
    // 一時停止は廃止: 過去の一時停止スナップショットは、区間合計を
    // 引き継いで今から計測中として取り込む（新規区間は Gate 側で送信）
    const nowMs = Date.now();
    setTimerSession({
      state: 'running',
      recordId: `temp-legacy-${nowMs}`,
      name: t.name ?? '',
      materialId: t.materialId ?? null,
      material: t.material ?? '',
      subject: t.subject ?? '',
      ...(t.taskId ? { taskId: t.taskId } : {}),
      segmentStartedAtMs: nowMs,
      accumulatedMs: t.accumulatedMs ?? 0,
      firstStartedAtMs:
        session && session.name === t.name
          ? session.firstStartedAtMs
          : (t.segmentStartedAtEpochMs ?? nowMs) - (t.accumulatedMs ?? 0),
      updatedAtMs: snap.updatedAtEpochMs,
    }, true);
    return true;
  }
  if (t.state === 'idle') {
    if (session) {
      // ウィジェット/LA側の停止を取り込む。終了済みとして記録し、
      // サーバーの停止が未着の再取得結果で復活しないようにする。
      // 開始直後の停止ではセッションが一時IDのままのため、実IDでも記録する。
      noteRecordStopped(session.recordId, snap.updatedAtEpochMs);
      noteRecordStopped(resolveRecordId(session.recordId), snap.updatedAtEpochMs);
      clearTimerSession(true);
      return true;
    }
    return false;
  }
  if (isRecordStopped(t.recordId)) return false;
  const next: TimerSession = {
    state: t.state,
    recordId: t.recordId,
    name: t.name,
    materialId: t.materialId,
    material: t.material,
    subject: t.subject,
    ...(t.taskId ? { taskId: t.taskId } : {}),
    segmentStartedAtMs: t.segmentStartedAtEpochMs,
    accumulatedMs: t.accumulatedMs,
    firstStartedAtMs:
      session && session.name === t.name
        ? session.firstStartedAtMs
        : t.segmentStartedAtEpochMs - t.accumulatedMs,
    updatedAtMs: snap.updatedAtEpochMs,
  };
  setTimerSession(next);
  return true;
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
    const actions: WidgetPendingAction[] = parsePendingActions(
      readGroupValue(PENDING_KEY)
    );
    const { ops, handledActionIds } = planFlushDetailed(actions);
    for (const op of ops) {
      try {
        await runMutation(op.kind, op.payload, op.label);
      } catch {
        /* 恒久失敗は落とす（再同期でサーバー真値へ寄せる） */
      }
    }
    if (actions.length > 0) {
      const doneIds = new Set(handledActionIds);
      // 送信中にウィジェット側で増えた分を消さないよう読み直して差し引く
      const now = parsePendingActions(readGroupValue(PENDING_KEY));
      const rest = now.filter((a) => !doneIds.has(a.actionId));
      if (rest.length === 0) {
        removeGroupValue(PENDING_KEY);
      } else {
        writeGroupValue(PENDING_KEY, JSON.stringify(rest));
      }
    }
    // ウィジェット側の一時停止・再開・終了をセッションへ反映する
    const applied = applySnapshotTimer();
    // オフラインで未送信のタイマー開始が残れば計測中表示を復元する
    // （終了済みの記録は復元しない）
    const pending = pendingOpenRecord();
    if (pending && !getOpenRecord() && !isRecordStopped(pending.id)) {
      setOpenRecordLocal(pending);
    }
    return ops.length + (applied ? 1 : 0);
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
  // Phase 46: 締切リマインダーを最新データで張り直す（完了で消える）
  scheduleDeadlineRefresh(d);
}

function scheduleWrite(): void {
  if (Platform.OS !== 'ios') return;
  if (writeTimer) clearTimeout(writeTimer);
  // 即時描画: 同一ティックの連続変化だけをまとめて即書き込む
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void writeLocalSnapshot();
    void reconcile();
  }, 0);
}

/**
 * ウィジェット側の保留トグルをデータへ重ねる（楽観表示の巻き戻し防止）。
 * ウィジェットでチェックして即アプリを開いたとき、ホーム／課題の
 * キャッシュ・取得結果が未チェックのまま描画されないよう、
 * 画面側の setData でも必ずこれを通す。
 */
export function applyWidgetPendingToData(data: DashData): DashData {
  if (Platform.OS !== 'ios') return data;
  const actions = parsePendingActions(readGroupValue(PENDING_KEY));
  if (!actions.some((a) => a.kind === 'toggle' && a.taskId)) return data;
  return {
    ...data,
    todayTasks: applyTogglesToList(data.todayTasks, actions),
    kadai: applyTogglesToList(data.kadai, actions),
  };
}

function applyWidgetPendingToggles(data: DashData | null): DashData | null {
  return data ? applyWidgetPendingToData(data) : data;
}

/** ローカル状態だけでスナップショットを書く（通信なし・即時描画用） */
async function writeSnapshotNow(): Promise<void> {
  const effective = applyWidgetPendingToggles(
    lastData ? applyPendingToData(lastData) : lastData
  );
  const snap = buildWidgetSnapshot(
    effective,
    getOpenRecord(),
    Date.now(),
    currentEvents(),
    getTimerSession(),
    examCountdown(),
    currentEvents(1),
    currentEvents(2)
  );
  writeAuth();
  // 主経路: App Group へ書いて即リロード（タイマー等のリアルタイム反映）
  lastWrittenSnapshotAtMs = snap.updatedAtEpochMs;
  writeGroupValue(SNAPSHOT_KEY, JSON.stringify(snap));
  // フォールバック用: 設定とタイマー状態をサーバーへも寄せる（変更時のみ送信）
  void syncWidgetServerSettings().catch(() => {});
  void syncWidgetTimerState(snap).catch(() => {});
  verifySnapshotWrite(snap);
  lastWriteDiag = { ...lastWriteDiag, reloadPresent: reloadWidgets() };
  // Live Activity の開始・終了はバッジの許可確認等を待たせない
  await syncLiveActivity(snap);
  void syncBadge(snap).catch(() => {});
}

let localWriting = false;
let localWriteAgain = false;

/**
 * ローカル状態だけの即時書き込み（通信なし）。
 * タイマー開始・終了などの操作は、通信中の整合処理（保留フラッシュ＋
 * 再取得）の後ろに並ばず、押した瞬間に App Group へ届く。
 * 書き込み直前にウィジェット側の最新タイマー状態を取り込むため、
 * ウィジェットで停止済みの計測中スナップショットを書き戻すこともない。
 */
async function writeLocalSnapshot(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  if (localWriting) {
    localWriteAgain = true;
    return;
  }
  localWriting = true;
  try {
    applySnapshotTimer();
    await writeSnapshotNow();
  } catch {
    /* ウィジェット同期の失敗でアプリを止めない */
  } finally {
    localWriting = false;
    if (localWriteAgain) {
      localWriteAgain = false;
      void writeLocalSnapshot();
    }
  }
}

let reconciling = false;
let reconcileAgain = false;

/**
 * 裏の整合処理: ウィジェット保留を流し、変化があれば取り直して書き直す。
 * 通信を伴うため即時書き込みとは分離し、操作の表示を待たせない。
 */
async function reconcile(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  if (reconciling) {
    reconcileAgain = true;
    return;
  }
  reconciling = true;
  try {
    const flushed = await flushWidgetActions().catch(() => 0);
    if (flushed > 0) {
      try {
        const fetchStartedAt = Date.now();
        const fresh = await fetchData();
        lastData = applyPendingToData(fresh);
        syncOpenRecord(fresh.openRecord, fetchStartedAt);
        const pending = pendingOpenRecord();
        if (pending && !getOpenRecord() && !isRecordStopped(pending.id)) {
          setOpenRecordLocal(pending);
        }
      } catch {
        /* 取得できなければ最後の既知データで書く */
      }
      await writeLocalSnapshot();
    }
  } catch {
    /* ウィジェット同期の失敗でアプリを止めない */
  } finally {
    reconciling = false;
    if (reconcileAgain) {
      reconcileAgain = false;
      void reconcile();
    }
  }
}

async function writeSnapshot(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  await writeLocalSnapshot();
  await reconcile();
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
      // Phase 46: タイマーが無い状態では開始バナーも残さない
      la.removeTimerStartNotification();
      if (activityId || la.getTimerActivityCount() > 0) {
        await la.endTimerActivity();
      }
      activityId = null;
      activityMaterial = null;
      activityStartMs = 0;
      return;
    }
    const startEpochMs = t.segmentStartedAtEpochMs;
    const accumulated = t.accumulatedMs / 1000;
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
    // タスク自体が教材のとき教材名＝タスク名。Live Activity で
    // 「タスク名│タスク名」と重ならないよう内容側は渡さない
    const laTaskName = t.materialName === t.name ? '' : t.name;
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
        taskId,
        laTaskName
      );
      activityMaterial = t.materialName;
      activityStartMs = startEpochMs;
      if (t.state === 'paused') {
        // 開始直後は計測中表示のため、一時停止状態へ寄せる
        await la.updateTimerActivity(
          true,
          startEpochMs,
          accumulated,
          snap.remainingCount,
          snap.doneMinutes,
          snap.totalMinutes,
          taskId
        );
      }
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
        taskId,
        laTaskName
      );
      activityMaterial = t.materialName;
      activityStartMs = startEpochMs;
    }
  } catch {
    /* Live Activity の失敗は無視する */
  }
}

/**
 * 指定日（0=今日）の予定を calStore の現在データから作る（Phase 48）。
 * 表示設定（effectiveHiddenNames）を適用し、共有カレンダーの予定を
 * ウィジェットへ漏らさない。生活予定（計画）は設定トグル
 * 「生活予定をウィジェットに表示」が ON のときだけ含める（既定 OFF）。
 * 終日の重複除去は buildEventsForDay 側。
 */
function currentEvents(dayOffset = 0): WidgetEventSnap[] {
  const today = lastData?.today ?? taskTodayJst();
  const cal = getCalData();
  const hidden = effectiveHiddenNames(
    cal?.calendars ?? [],
    hiddenCalendarsNow(),
    shownCalendarsNow()
  );
  return buildEventsForDay(
    cal?.events ?? [],
    addDaysYmd(today, dayOffset),
    hidden,
    prefEnabled('widgetLifeEvents')
  );
}

/** 起動時に一度だけ呼ぶ: タイマー変化への追従を開始する */
export function initWidgetSync(): void {
  if (started || Platform.OS !== 'ios') return;
  started = true;
  subscribeOpenRecord(() => {
    // 即時描画: ローカル書き込みを先に、整合処理は裏で追いつく
    void writeLocalSnapshot();
    void reconcile();
  });
  // Phase 46: カレンダー取得・編集のたびに予定ウィジェットへ反映する
  subscribeCalData(() => {
    scheduleWrite();
  });
}

/**
 * フォアグラウンド復帰・再同期後・バッジ設定変更時に呼ぶ:
 * 保留アクションを流してから最新データを取り直し、スナップショットと
 * Live Activity を寄せる（アプリ終了中に残った Activity の整合もここで行う）。
 */
export async function syncWidgetNow(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  // フォールバック経路の維持: 入れ直し直後はサーバーの設定を復元し、
  // ウィジェットのペアリング受付を開く（主経路は App Group）
  await restoreWidgetServerSettingsOnce().catch(() => {});
  await ensureWidgetPairing().catch(() => {});
  await flushWidgetActions().catch(() => 0);
  try {
    const fetchStartedAt = Date.now();
    lastData = await fetchData();
    syncOpenRecord(lastData.openRecord, fetchStartedAt);
    const pending = pendingOpenRecord();
    if (pending && !getOpenRecord() && !isRecordStopped(pending.id)) {
      setOpenRecordLocal(pending);
    }
  } catch {
    /* 取得できなければ最後の既知データで書く */
  }
  // Phase 46: 今日の予定を最新化してから書く（予定ウィジェット用）
  await refreshCalWeek(mondayOf(lastData?.today ?? todayJst())).catch(
    () => false
  );
  // Phase 48: 明日・明後日の予定を確実に持つため翌週も取る
  await refreshCalWeek(
    addDaysYmd(mondayOf(lastData?.today ?? todayJst()), 7)
  ).catch(() => false);
  await writeSnapshot();
}

/** ウィジェット側が App Group へ書く診断（次回 .ipa 以降。読めれば入れ物は一致している） */
export interface WidgetSideDiag {
  resolvedID?: string;
  /** 実際にスナップショットが読めた suite（ウィジェット側の記録） */
  foundInID?: string;
  /** ウィジェット側が走査した候補 suite 全て */
  candidates?: string[];
  loadResult?: string;
  snapshotDate?: string;
  atEpochMs?: number;
}

/** 候補 suite ごとの中身の有無（設定診断用） */
export interface WidgetCandidateState {
  id: string;
  hasSnapshot: boolean;
  hasWidgetDiag: boolean;
}

/** 設定画面の診断表示用: App Group 候補・書き込み検証・ウィジェット側診断 */
export function widgetDiag(): {
  groupId: string;
  candidates: string[];
  candidateStates: WidgetCandidateState[];
  snapshotAt: number | null;
  snapshotDate: string | null;
  write: WidgetWriteDiag;
  nativeModulePresent: boolean;
  extensionStoragePresent: boolean;
  widgetSide: WidgetSideDiag | null;
} {
  let groupId = CODED_GROUP_ID;
  try {
    groupId = liveActivityModule()?.getResolvedAppGroupID() ?? CODED_GROUP_ID;
  } catch {
    /* 解決できなければコード上の ID */
  }
  // 候補はネイティブの全走査リストを優先（旧ビルドでは JS 側の2候補に落とす）
  let candidates = groupIDs();
  const candidateStates: WidgetCandidateState[] = [];
  try {
    const la = liveActivityModule();
    if (la && typeof la.getAppGroupCandidates === 'function') {
      const native = la.getAppGroupCandidates();
      if (native.length > 0) candidates = native;
    }
    if (la && typeof la.getAppGroupValueFrom === 'function') {
      for (const id of candidates) {
        candidateStates.push({
          id,
          hasSnapshot: la.getAppGroupValueFrom(id, SNAPSHOT_KEY) != null,
          hasWidgetDiag: la.getAppGroupValueFrom(id, WIDGET_DIAG_KEY) != null,
        });
      }
    }
  } catch {
    /* 候補別状態が取れなければ空のまま */
  }
  let snapshotAt: number | null = null;
  let snapshotDate: string | null = null;
  try {
    const json = readGroupValue(SNAPSHOT_KEY);
    if (json) {
      const snap = JSON.parse(json) as WidgetSnapshot;
      snapshotAt = snap.updatedAtEpochMs ?? null;
      snapshotDate = snap.date ?? null;
    }
  } catch {
    snapshotAt = null;
    snapshotDate = null;
  }
  let widgetSide: WidgetSideDiag | null = null;
  try {
    // 候補全てから診断を集め、一番新しいものを採る（古い suite の残骸に引きずられない）
    const la = liveActivityModule();
    if (la && typeof la.getAppGroupValueFrom === 'function') {
      for (const id of candidates) {
        const json = la.getAppGroupValueFrom(id, WIDGET_DIAG_KEY);
        if (!json) continue;
        const parsed = JSON.parse(json) as WidgetSideDiag;
        if (!widgetSide || (parsed.atEpochMs ?? 0) > (widgetSide.atEpochMs ?? 0)) {
          widgetSide = parsed;
        }
      }
    }
    if (!widgetSide) {
      const json = readGroupValue(WIDGET_DIAG_KEY);
      if (json) widgetSide = JSON.parse(json) as WidgetSideDiag;
    }
  } catch {
    widgetSide = null;
  }
  return {
    groupId,
    candidates,
    candidateStates,
    snapshotAt,
    snapshotDate,
    write: lastWriteDiag,
    nativeModulePresent: liveActivityModule() !== null,
    extensionStoragePresent: extensionStorageNativePresent(),
    widgetSide,
  };
}

/** ログアウト時に呼ぶ: ウィジェットへ残りタスク・認証・保留アクションを残さない */
export async function clearWidgetSnapshot(): Promise<void> {
  if (Platform.OS !== 'ios') return;
  lastData = null;
  clearTimerSession();
  try {
    const snap = buildWidgetSnapshot(null, null, Date.now(), [], null, examCountdown());
    writeGroupValue(SNAPSHOT_KEY, JSON.stringify(snap));
    removeGroupValue(AUTH_KEY);
    removeGroupValue(PENDING_KEY);
    removeGroupValue(OPEN_ADD_KEY);
    reloadWidgets();
    await syncBadge(snap);
    await syncLiveActivity(snap);
  } catch {
    /* noop */
  }
}

/* ---------- サーバー取得（フォールバック、2026-12-10 本人決定で降格） ----------
 * 主経路は App Group 共有コンテナ（書き込み＋即リロード）。
 * サーバー経路は App Group が使えない場合の保険として残す:
 * アプリは設定（試験リスト等）とタイマー状態をサーバーへ同期し、
 * ウィジェット端末のペアリング受付を開く。 */

export interface WidgetServerStatus {
  widgetConfigured: boolean;
  devices: { idSuffix: string; registeredAt: number; lastSeenAt: number }[];
  pairUntil: number;
  settingsUpdatedAt: number;
  timerState: string;
  timerUpdatedAt: number;
}

export async function fetchWidgetServerStatus(): Promise<WidgetServerStatus | null> {
  try {
    const r = await get('/api/widget/status');
    if (!r || r.ok !== true) return null;
    return {
      widgetConfigured: r.widgetConfigured === true,
      devices: Array.isArray(r.devices) ? r.devices : [],
      pairUntil: Number(r.pairUntil) || 0,
      settingsUpdatedAt: Number(r.settingsUpdatedAt) || 0,
      timerState: String(r.timerState ?? 'idle'),
      timerUpdatedAt: Number(r.timerUpdatedAt) || 0,
    };
  } catch {
    return null;
  }
}

/** ウィジェットのペアリング受付を10分開く（設定画面のボタン用） */
export async function openWidgetPairing(): Promise<boolean> {
  try {
    const r = await post('/api/widget/pair', {});
    return r?.ok === true;
  } catch {
    return false;
  }
}

/** 連携済みウィジェット端末を全て外す（設定画面のボタン用） */
export async function resetWidgetDevices(): Promise<boolean> {
  try {
    const r = await post('/api/widget/devices/reset', {});
    return r?.ok === true;
  } catch {
    return false;
  }
}

let lastPairCheckAt = 0;

/** 連携済み端末が居ない／長く見えていないときだけ受付を開く */
async function ensureWidgetPairing(): Promise<void> {
  const now = Date.now();
  if (now - lastPairCheckAt < 10 * 60 * 1000) return;
  lastPairCheckAt = now;
  const st = await fetchWidgetServerStatus();
  if (!st || !st.widgetConfigured) return;
  const lastSeen = st.devices.reduce((m, d) => Math.max(m, d.lastSeenAt), 0);
  if (st.devices.length === 0 || now - lastSeen > 2 * 60 * 60 * 1000) {
    await openWidgetPairing();
  }
}

let serverSettingsRestored = false;

/** 入れ直し直後（端末に試験リストの保存が無い）だけサーバー設定を復元する */
async function restoreWidgetServerSettingsOnce(): Promise<void> {
  if (serverSettingsRestored) return;
  serverSettingsRestored = true;
  if (examListWasStored()) return;
  try {
    const r = await get('/api/widget/settings');
    const s = r?.settings;
    if (s && Number(s.updatedAt) > 0) {
      applyServerWidgetSettings(s);
    }
  } catch {
    /* 復元できなければ端末の既定のまま */
  }
}

let lastSentSettingsJson = '';

async function syncWidgetServerSettings(): Promise<void> {
  const payload = {
    examList: examList(),
    showLifeEvents: prefEnabled('widgetLifeEvents'),
    hiddenCalendars: hiddenCalendarsNow(),
    badge: prefEnabled('badge'),
    timerStartNotify: prefEnabled('timerStartNotify'),
  };
  const json = JSON.stringify(payload);
  if (json === lastSentSettingsJson) return;
  const r = await post('/api/widget/settings', payload);
  if (r?.ok === true) lastSentSettingsJson = json;
}

let lastSentTimerJson = '';

async function syncWidgetTimerState(snap: WidgetSnapshot): Promise<void> {
  const t = snap.timer;
  const session = getTimerSession();
  const payload =
    t.state === 'idle'
      ? {
          state: 'idle',
          recordId: '',
          taskId: '',
          name: '',
          materialId: '',
          material: '',
          subject: '',
          segmentStartedAtEpochMs: 0,
          accumulatedMs: 0,
          pausedAtEpochMs: 0,
        }
      : {
          state: t.state,
          recordId: t.recordId ?? '',
          taskId: t.taskId ?? '',
          name: t.name ?? '',
          materialId: t.materialId ?? '',
          material: t.material ?? '',
          subject: t.subject ?? '',
          segmentStartedAtEpochMs: t.segmentStartedAtEpochMs ?? 0,
          accumulatedMs: t.accumulatedMs ?? 0,
          pausedAtEpochMs:
            t.state === 'paused'
              ? t.pausedAtEpochMs
              : session?.pausedAtMs ?? 0,
        };
  const json = JSON.stringify(payload);
  if (json === lastSentTimerJson) return;
  const r = await post('/api/widget/timer-state', {
    ...payload,
    updatedAtEpochMs: Date.now(),
  });
  if (r?.ok === true) lastSentTimerJson = json;
}

/** ウィジェットの課題追加要求（サーバー経由）を1回だけ消費する */
export async function consumeOpenAddTaskRequestServer(): Promise<boolean> {
  try {
    const r = await post('/api/widget/open-add/consume', {});
    return r?.requested === true;
  } catch {
    return false;
  }
}

/**
 * コントロールセンターの「課題追加」から開かれたかを確認する。
 * 直近2分以内の要求だけを有効とし、読んだら消す。
 */
export function consumeOpenAddTaskRequest(): boolean {
  if (Platform.OS !== 'ios') return false;
  const raw = readGroupValue(OPEN_ADD_KEY);
  if (!raw) return false;
  removeGroupValue(OPEN_ADD_KEY);
  const at = Number(raw);
  return Number.isFinite(at) && Date.now() - at < 120000;
}
