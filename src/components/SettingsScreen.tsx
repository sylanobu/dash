import React, { useCallback, useEffect, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Constants from 'expo-constants';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../lib/AuthContext';
import {
  ensureCalWeek,
  initCalendarSource,
  refreshCalWeek,
  resetCalForSourceSwitch,
  useCalStore,
} from '../lib/calStore';
import { setEventKitEnabled, useCalSource } from '../lib/calSource';
import {
  getBackgroundCheckState,
  runBackgroundCheckNow,
  syncBackgroundCheckSettings,
} from '../lib/bgCheck';
import {
  refreshDeadlineNotifications,
  useDeadlineNotifyState,
} from '../lib/deadlineNotify';
import { removeTimerStartBanner } from '../lib/timerStartNotify';
import {
  getNotifyPermission,
  refreshMorningNotification,
  requestNotifyPermission,
  useMorningNotifyState,
} from '../lib/morningNotify';
import {
  BadgePermissionState,
  WidgetServerStatus,
  ensureBadgePermission,
  fetchWidgetServerStatus,
  getBadgePermissionState,
  openWidgetPairing,
  resetWidgetDevices,
  syncWidgetNow,
  widgetDiag,
} from '../lib/widgetSync';
import {
  discardItem,
  retryFailed,
  useOfflineQueue,
} from '../lib/offlineQueue';
import { flushOfflineQueue, requestResync, useResyncHandler } from '../lib/resync';
import { clearAppCache } from '../lib/cacheClear';
import { daysBetween, fmtDateJa, mondayOf, todayJst } from '../lib/date';
import {
  addExam,
  ExamItem,
  isCalendarHidden,
  nearestExamItem,
  removeExam,
  setBgIntervalMinutes,
  setCalendarHidden,
  setPref,
  updateExam,
  useBgIntervalMinutes,
  useExamList,
  useHiddenCalendars,
  usePref,
  useShownCalendars,
} from '../lib/prefs';
import { C, FONT, common } from '../lib/theme';
import { DateField, Input, Popup, Seg, SwitchRow } from './fields';
import { DelConfirm } from './EditPopups';
import { useTabBarClearance } from '../lib/useTabBarClearance';
import { BUILD_DATE_ISO } from '../lib/version';
import { GlassFill } from './GlassFill';
import {
  WebPullRefreshIndicator,
  useWebPullToRefresh,
} from './PullToRefresh';
import { Btn, Flash, useFlash } from './ui';

/** 「2026年12月3日 20:29」形式（JST の日時） */
function fmtBuildDate(iso: string): string {
  const d = new Date(iso);
  const jst = new Date(d.getTime() + 9 * 3600 * 1000);
  const hh = String(jst.getUTCHours()).padStart(2, '0');
  const mm = String(jst.getUTCMinutes()).padStart(2, '0');
  return `${jst.getUTCFullYear()}年${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日 ${hh}:${mm}`;
}

/** epoch ms →「12月7日 7:00」（JST） */
function fmtFireAt(ms: number): string {
  const jst = new Date(ms + 9 * 3600 * 1000);
  const hh = jst.getUTCHours();
  const mm = String(jst.getUTCMinutes()).padStart(2, '0');
  return `${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日 ${hh}:${mm}`;
}

/**
 * 設定タブ（ユーザー指定で追加した5タブ目。Web 版には無い RN 側の追加画面）。
 * 最低限ログアウトを置き、フッターにバージョンと最終更新（日時）を出す。
 * 最終更新はビルド/公開時に生成される src/lib/version.ts のタイムスタンプ。
 */
export default function SettingsScreen() {
  const { signOut } = useAuth();
  // Phase 10: ハプティクスの設定（既定 ON）
  // Phase 18: 終了サウンド廃止に伴いサウンド設定は削除
  const hapticsOn = usePref('haptics');
  // Phase 13（項目D）+ Phase 21: 表示するカレンダーの選択
  // （共有カレンダーは既定でオフ、上書きは prefs に保持される）
  const calStore = useCalStore();
  const calendars = calStore.data?.calendars || [];
  const hiddenCals = useHiddenCalendars();
  const shownCals = useShownCalendars();
  useEffect(() => {
    // カレンダー一覧の取得元（無ければ今週分を取りに行く）
    if (!calStore.data) ensureCalWeek(mondayOf(todayJst()));
  }, []);
  const insets = useSafeAreaInsets();
  const bottomClearance = useTabBarClearance(30);
  const [busy, setBusy] = useState(false);
  // Phase 11（項目3）: キャッシュ削除の確認ポップアップと完了トースト
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, flash] = useFlash();
  const version = Constants.expoConfig?.version || '—';

  // Phase 44: 端末カレンダー連携・朝の通知・未送信キュー
  const eventKitOn = usePref('eventKit');
  const calSource = useCalSource();
  const morningOn = usePref('morningNotify');
  const notifyState = useMorningNotifyState();
  // Phase 46: 締切リマインダー（前日7:00）
  const deadlineOn = usePref('deadlineNotify');
  const deadlineState = useDeadlineNotifyState();
  // Phase 46: タイマー開始バナーと BG 定期チェック
  const timerStartOn = usePref('timerStartNotify');
  const bgCheckOn = usePref('bgCheck');
  const bgInterval = useBgIntervalMinutes();
  const [bgState, setBgState] = useState(() => getBackgroundCheckState());
  const [bgChecking, setBgChecking] = useState(false);
  // Phase 45: アイコンバッジ（今日の残りタスク数）
  const badgeOn = usePref('badge');
  // Phase 48 修正: 生活予定（計画）を予定ウィジェットに出すか
  const widgetLifeOn = usePref('widgetLifeEvents');
  // ウィジェット診断（App Group の解決結果とスナップショットの読み戻し）
  const [diag, setDiag] = useState(() => widgetDiag());
  // サーバー取得方式: サーバー側の連携状態（最終取得・ペアリング）
  const [serverStatus, setServerStatus] = useState<WidgetServerStatus | null>(
    null
  );
  const [serverStatusAtMs, setServerStatusAtMs] = useState(0);
  const refreshServerStatus = () => {
    void fetchWidgetServerStatus().then((s) => {
      setServerStatus(s);
      setServerStatusAtMs(Date.now());
    });
  };
  useEffect(() => {
    refreshServerStatus();
  }, []);
  // Phase 46: バッジ許可の状態（iOS 設定でバッジだけオフ等を案内する）
  const [badgeState, setBadgeState] = useState<BadgePermissionState>('unavailable');
  const queue = useOfflineQueue();
  const pendingItems = queue.filter((i) => i.status === 'pending');
  const failedItems = queue.filter((i) => i.status === 'failed');
  const [flushing, setFlushing] = useState(false);
  useEffect(() => {
    // iOS 設定側で許可が変わっている場合に備え、開くたびに解決し直す
    void initCalendarSource();
    void getNotifyPermission();
    void refreshMorningNotification();
    void refreshDeadlineNotifications();
    void Promise.resolve().then(() => setBgState(getBackgroundCheckState()));
    void getBadgePermissionState().then(setBadgeState);
  }, []);

  const onEventKitToggle = async (v: boolean) => {
    const r = await setEventKitEnabled(v, () => {
      void resetCalForSourceSwitch();
    });
    if (v && !r.ok) {
      flash(
        r.permission === 'unavailable'
          ? 'この環境では端末カレンダー連携は使えません'
          : r.permission === 'writeOnly'
            ? 'カレンダーのフルアクセスが必要です。iOS の設定 → しずく → カレンダーで「フルアクセス」に変更してください'
            : 'カレンダーの許可が必要です。iOS の設定から許可してください'
      );
      return;
    }
    flash(
      v
        ? '端末カレンダー連携をオンにしました'
        : '端末カレンダー連携をオフにしました'
    );
  };

  const onMorningToggle = async (v: boolean) => {
    setPref('morningNotify', v);
    if (v) {
      const p = await requestNotifyPermission();
      if (p === 'denied') {
        flash('通知の許可が必要です。iOS の設定から許可してください');
      } else if (p === 'unavailable') {
        flash('この環境では通知は使えません');
      }
    }
    await refreshMorningNotification();
  };

  const onDeadlineToggle = async (v: boolean) => {
    setPref('deadlineNotify', v);
    if (v) {
      const p = await requestNotifyPermission();
      if (p === 'denied') {
        flash('通知の許可が必要です。iOS の設定から許可してください');
      } else if (p === 'unavailable') {
        flash('この環境では通知は使えません');
      }
    }
    await refreshDeadlineNotifications({ force: true });
  };

  const onTimerStartToggle = async (v: boolean) => {
    setPref('timerStartNotify', v);
    if (v) {
      const p = await requestNotifyPermission();
      if (p === 'denied') {
        flash('通知の許可が必要です。iOS の設定から許可してください');
      } else if (p === 'unavailable') {
        flash('この環境では通知は使えません');
      }
    } else {
      removeTimerStartBanner();
    }
    await syncWidgetNow();
  };

  const onWidgetLifeToggle = async (v: boolean) => {
    setPref('widgetLifeEvents', v);
    await syncWidgetNow();
    flash(
      v
        ? '生活予定をウィジェットに表示します'
        : '生活予定をウィジェットに出しません'
    );
  };

  const onBgCheckToggle = async (v: boolean) => {
    setPref('bgCheck', v);
    if (v) {
      const p = await requestNotifyPermission();
      if (p === 'denied') {
        flash('通知の許可が必要です。iOS の設定から許可してください');
      } else if (p === 'unavailable') {
        flash('この環境では通知は使えません');
      }
    }
    syncBackgroundCheckSettings();
    setBgState(getBackgroundCheckState());
  };

  const onBgIntervalChange = (v: string) => {
    setBgIntervalMinutes(Number(v));
    syncBackgroundCheckSettings();
  };

  const doBgCheckNow = async () => {
    if (bgChecking) return;
    setBgChecking(true);
    try {
      const r = await runBackgroundCheckNow();
      setBgState(getBackgroundCheckState());
      if (!r.ok) {
        flash('確認に失敗しました。接続を確認してください');
      } else if (r.notified > 0) {
        flash(`新しいお知らせが ${r.notified} 件ありました`);
      } else {
        flash('新しいお知らせはありませんでした');
      }
    } finally {
      setBgChecking(false);
    }
  };

  const onBadgeToggle = async (v: boolean) => {
    setPref('badge', v);
    if (v) {
      const st = await ensureBadgePermission();
      setBadgeState(st);
      if (st === 'denied') {
        flash('通知の許可が必要です。iOS の設定から許可してください');
      } else if (st === 'badgeOff') {
        flash('iOS の設定でバッジがオフになっています');
      } else if (st === 'unavailable') {
        flash('この環境ではバッジは使えません');
      }
    }
    await syncWidgetNow();
    setBadgeState(await getBadgePermissionState());
  };

  const doFlushQueue = async () => {
    if (flushing) return;
    setFlushing(true);
    try {
      const r = await flushOfflineQueue();
      if (r.remaining > 0) {
        flash('まだ送信できませんでした。接続を確認してください');
      } else if (r.failed > 0) {
        flash('一部の変更の送信に失敗しました');
      } else {
        flash('すべて送信しました');
      }
    } finally {
      setFlushing(false);
    }
  };

  const doRetryFailed = async () => {
    if (flushing) return;
    setFlushing(true);
    try {
      await retryFailed();
      await flushOfflineQueue();
      flash('再送しました');
    } finally {
      setFlushing(false);
    }
  };

  const doClearCache = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearAppCache();
      // Web は clearAppCache の中でハードリロードする（ここには戻らない）
      setConfirmOpen(false);
      flash('キャッシュを削除しました');
    } finally {
      setClearing(false);
    }
  };

  // Phase 42: 設定ページの引っ張り再同期はカレンダー一覧の元データ
  // （今週の予定）を強制再取得する。全再同期時は中央で更新済み。
  useResyncHandler(
    'settings',
    useCallback(async (payload) => {
      if (payload.all) return;
      const ok = await refreshCalWeek(mondayOf(todayJst()));
      if (!ok) throw new Error('予定の再同期に失敗しました');
    }, [])
  );

  const doResyncAll = async () => {
    if (resyncing || clearing) return;
    setResyncing(true);
    try {
      await requestResync('all');
      flash('すべて再同期しました');
    } catch {
      flash('再同期に失敗しました。もう一度お試しください');
    } finally {
      setResyncing(false);
    }
  };

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await requestResync('settings');
    } catch {
      flash('再同期に失敗しました');
    } finally {
      setRefreshing(false);
    }
  }, [flash]);
  const webPull = useWebPullToRefresh(onRefresh, refreshing);

  const logout = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await signOut();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={common.screen}>
      <ScrollView
        contentContainerStyle={{
          paddingBottom: bottomClearance,
          paddingTop: insets.top,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={C.blue}
            title="再同期中"
            titleColor={C.slate}
          />
        }
        {...webPull.touchHandlers}
      >
        <View style={styles.head}>
          <Text style={styles.title}>設定</Text>
        </View>

        <View style={[common.card, { marginTop: 0 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>アカウント</Text>
          </View>
          <Text style={styles.note}>
            ログアウトすると、次回はパスワードの入力が必要になります。
          </Text>
          <Btn
            label="ログアウト"
            variant="ghost"
            disabled={busy}
            onPress={logout}
            style={{ marginTop: 14 }}
          />
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>フィードバック</Text>
          </View>
          <SwitchRow
            label="触覚フィードバック"
            value={hapticsOn}
            onChange={(v) => setPref('haptics', v)}
          />
          <Text style={styles.note}>
            ドラッグの着地、時刻ホイール、タスク完了、タイマー開始・停止、保存成功で軽く振動します（アプリ版のみ）。
          </Text>
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>端末カレンダー</Text>
          </View>
          <SwitchRow
            label="端末カレンダー連携"
            value={eventKitOn}
            onChange={(v) => void onEventKitToggle(v)}
          />
          <Text style={[styles.note, { marginTop: 10 }]}>
            {calSource.permission === 'unavailable'
              ? 'この環境（Web / Expo Go）では使えません。アプリ版で、iPhone のカレンダーを直接読み書きできます。'
              : calSource.source === 'eventkit'
                ? '現在、iPhone のカレンダー（EventKit）で予定を読み書きしています。オフラインでも予定の編集ができます。'
                : eventKitOn && calSource.permission === 'writeOnly'
                  ? 'カレンダーのフルアクセスが必要です。今は「追加のみ」許可のため、サーバー経由（CalDAV）で読み書きしています。iOS の設定 → しずく → カレンダーで「フルアクセス」に変更してください。'
                  : eventKitOn && calSource.permission === 'denied'
                    ? 'カレンダーの許可がないため、サーバー経由（CalDAV）で読み書きしています。iOS の設定から許可すると切り替わります。'
                  : '現在、サーバー経由（CalDAV）で予定を読み書きしています。オンにすると iPhone のカレンダーを直接使うようになります。'}
          </Text>
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>通知</Text>
          </View>
          <SwitchRow
            label="朝の通知（7:00）"
            value={morningOn}
            onChange={(v) => void onMorningToggle(v)}
          />
          <Text style={[styles.note, { marginTop: 10 }]}>
            {notifyState.permission === 'unavailable'
              ? 'この環境では通知は使えません（アプリ版のみ）。'
              : !morningOn
                ? '毎朝 7:00 に、その日のタスク件数と目安時間を通知します。'
                : notifyState.permission === 'denied'
                  ? '通知の許可がありません。iOS の設定から許可してください。'
                  : notifyState.nextFireAt
                    ? `次回は ${fmtFireAt(notifyState.nextFireAt)} に通知します。`
                    : '毎朝 7:00 に、その日のタスク件数と目安時間を通知します。'}
          </Text>
          <View style={{ marginTop: 14 }}>
            <SwitchRow
              label="締切リマインダー（前日7:00）"
              value={deadlineOn}
              onChange={(v) => void onDeadlineToggle(v)}
            />
          </View>
          <Text style={[styles.note, { marginTop: 10 }]}>
            {deadlineState.permission === 'unavailable'
              ? 'この環境では通知は使えません（アプリ版のみ）。'
              : !deadlineOn
                ? '提出期限の前日 7:00 に、明日が締切の課題を通知します。'
                : deadlineState.permission === 'denied'
                  ? '通知の許可がありません。iOS の設定から許可してください。'
                  : deadlineState.nextFireAt
                    ? `次回は ${fmtFireAt(deadlineState.nextFireAt)} に通知します（${deadlineState.scheduledCount}件分を予約中）。完了した課題は通知しません。`
                    : '提出期限の前日 7:00 に、明日が締切の課題を通知します。完了した課題は通知しません。'}
          </Text>
          <View style={{ marginTop: 14 }}>
            <SwitchRow
              label="タイマー開始の通知"
              value={timerStartOn}
              onChange={(v) => void onTimerStartToggle(v)}
            />
          </View>
          <Text style={[styles.note, { marginTop: 10 }]}>
            ウィジェットやショートカットからタイマーを開始したときに、ロック画面のタイマー表示に加えて通知バナーでも知らせます（音は鳴りません）。アプリを開いている間の開始では出しません。一時停止からの再開では出ず、終了すると消えます。
          </Text>
          <View style={{ marginTop: 14 }}>
            <SwitchRow
              label="バッジ表示"
              value={badgeOn}
              onChange={(v) => void onBadgeToggle(v)}
            />
          </View>
          <Text style={[styles.note, { marginTop: 10 }]}>
            アプリのアイコンに今日の残りタスク数を表示します。ウィジェットはホーム画面を長押し→「＋」から追加でき、チェックでタスク完了、再生ボタンでタイマーを直接開始できます。学習タイマーを開始するとロック画面に経過時間が出ます（アプリ版のみ）。
            {badgeOn && badgeState === 'denied'
              ? ' 通知が許可されていないため、バッジは表示されません。iOS の設定→通知→しずく から許可してください。'
              : badgeOn && badgeState === 'badgeOff'
                ? ' iOS の設定でバッジがオフになっています。設定→通知→しずく で「バッジ」をオンにしてください。'
                : badgeOn && badgeState === 'undetermined'
                  ? ' バッジ表示には通知の許可が必要です。'
                  : ''}
          </Text>
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>新着チェック</Text>
          </View>
          <SwitchRow
            label="新着チェック"
            value={bgCheckOn}
            onChange={(v) => void onBgCheckToggle(v)}
          />
          <Text style={[styles.note, { marginTop: 10 }]}>
            アプリを開いていない間も、銀ペンからのお知らせ・今日のタスクの追加・明日期限の課題・予定の変更を定期的に確認して通知します。実行時刻はiOSが決めるため、数十分〜数時間遅れることがあります。アプリを強制終了すると次に開くまで実行されません。
          </Text>
          {!bgState.available ? (
            <Text style={[styles.note, { marginTop: 10 }]}>
              この環境では新着チェックは使えません（アプリ版のみ）。
            </Text>
          ) : (
            <>
              {bgState.refreshStatus !== 'available' ? (
                <Text style={[styles.note, { marginTop: 10 }]}>
                  iPhoneの設定でDashの『Appのバックグラウンド更新』をONにしてください。
                </Text>
              ) : null}
              <Text style={[styles.note, { marginTop: 14 }]}>確認の間隔（最短）</Text>
              <View style={{ marginTop: 8 }}>
                <Seg
                  value={String(bgInterval)}
                  options={[
                    ['15', '15分'],
                    ['30', '30分'],
                    ['60', '1時間'],
                    ['180', '3時間'],
                  ]}
                  onChange={onBgIntervalChange}
                />
              </View>
              <Text style={[styles.note, { marginTop: 12 }]}>
                {bgState.lastCheckedAt
                  ? `最終確認：${fmtFireAt(bgState.lastCheckedAt)}`
                  : '最終確認：まだ確認していません'}
              </Text>
              <Btn
                label={bgChecking ? '確認中…' : '今すぐ確認'}
                variant="blue"
                disabled={bgChecking || !bgCheckOn}
                onPress={() => void doBgCheckNow()}
                style={{ marginTop: 12 }}
              />
              <Text style={[styles.note, { marginTop: 16 }]}>通知履歴</Text>
              {bgState.history.length === 0 ? (
                <Text style={[styles.note, { marginTop: 6 }]}>
                  まだ通知はありません。
                </Text>
              ) : (
                bgState.history.slice(0, 10).map((h, i) => (
                  <Text key={`${h.at}-${i}`} style={[styles.note, { marginTop: 6 }]}>
                    ・{fmtFireAt(h.at)} {h.title}
                    {h.body ? `：${h.body}` : ''}
                  </Text>
                ))
              )}
            </>
          )}
        </View>

        <ExamCountdownCard flash={flash} />

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>ウィジェット</Text>
          </View>
          <SwitchRow
            label="生活予定をウィジェットに表示"
            value={widgetLifeOn}
            onChange={(v) => void onWidgetLifeToggle(v)}
          />
          <Text style={styles.note}>
            オンにすると、計画カレンダーの生活予定（学校・部活・睡眠など）も予定ウィジェットに出ます。オフのときは生活予定を除いた予定だけを表示します。
          </Text>
          <Text style={[styles.note, { marginTop: 10 }]}>
            診断: グループ …{diag.groupId.slice(-12)}
            {'\n'}候補 {diag.candidates.map((id) => `…${id.slice(-12)}`).join(' / ')}
            {'\n'}書き込み{' '}
            {diag.write.atMs
              ? `${new Date(diag.write.atMs).toLocaleTimeString('ja-JP', {
                  hour: '2-digit',
                  minute: '2-digit',
                })} 読み戻し${diag.write.readBackOk ? 'OK' : 'NG'}`
              : 'なし'}
            {'\n'}スナップショット日付 {diag.snapshotDate ?? 'なし'}
            {'\n'}リロード経路 {diag.write.reloadPresent ? 'あり' : 'なし'}
            （ネイティブ{diag.nativeModulePresent ? 'あり' : 'なし'} / ExtensionStorage
            {diag.extensionStoragePresent ? 'あり' : 'なし'}）
            {diag.candidateStates.length > 0
              ? `\n候補別 ${diag.candidateStates
                  .map(
                    (s) =>
                      `…${s.id.slice(-12)}: スナップ${s.hasSnapshot ? '有' : '無'}・診断${s.hasWidgetDiag ? '有' : '無'}`
                  )
                  .join(' / ')}`
              : ''}
            {'\n'}ウィジェット側{' '}
            {diag.widgetSide
              ? `読込 ${diag.widgetSide.loadResult ?? '?'} / 日付 ${diag.widgetSide.snapshotDate ?? '?'} / 読めた入れ物 …${(diag.widgetSide.foundInID || diag.widgetSide.resolvedID || '').slice(-12)}${diag.widgetSide.candidates ? ` / 候補 ${diag.widgetSide.candidates.map((id) => `…${id.slice(-12)}`).join(' / ')}` : ''}`
              : '診断なし（入れ物不一致か旧ビルド）'}
          </Text>
          <Text style={[styles.note, { marginTop: 10 }]}>
            サーバー取得: {serverStatus
              ? serverStatus.widgetConfigured
                ? `連携デバイス ${serverStatus.devices.length}件` +
                  (serverStatus.devices.length
                    ? ` / 最終取得 ${new Date(Math.max(...serverStatus.devices.map((d) => d.lastSeenAt))).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`
                    : '（未連携。下の許可ボタンで受付を開いてください）') +
                  (serverStatus.pairUntil > serverStatusAtMs
                    ? ` / ペアリング受付中（あと${Math.max(1, Math.ceil((serverStatus.pairUntil - serverStatusAtMs) / 60000))}分）`
                    : '') +
                  (serverStatus.settingsUpdatedAt
                    ? `\n試験リスト同期 ${new Date(serverStatus.settingsUpdatedAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`
                    : '')
                : 'サーバー未設定'
              : '確認中…'}
          </Text>
          <Pressable
            onPress={() => {
              void syncWidgetNow().then(() => {
                setDiag(widgetDiag());
                refreshServerStatus();
              });
            }}
            style={{ marginTop: 8 }}
          >
            <Text style={styles.note}>ウィジェットへ今すぐ書き込む</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void openWidgetPairing().then(refreshServerStatus);
            }}
            style={{ marginTop: 8 }}
          >
            <Text style={styles.note}>ウィジェット連携を許可（10分）</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              void resetWidgetDevices().then(refreshServerStatus);
            }}
            style={{ marginTop: 8 }}
          >
            <Text style={styles.note}>ウィジェット連携をリセット</Text>
          </Pressable>
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>表示するカレンダー</Text>
          </View>
          <Text style={styles.note}>
            オフにしたカレンダーの予定は、カレンダー・時間割・週間表示に出なくなります。共有カレンダーは最初からオフになっています。
          </Text>
          {calendars.length === 0 ? (
            <Text style={[styles.note, { marginTop: 10 }]}>
              カレンダー一覧を読み込み中です。
            </Text>
          ) : (
            calendars.map((c, i) => (
              <View key={c.href || c.name} style={i > 0 ? { marginTop: 10 } : { marginTop: 10 }}>
                <SwitchRow
                  label={c.name}
                  value={!isCalendarHidden(c, hiddenCals, shownCals)}
                  onChange={(v) => setCalendarHidden(c.name, !v)}
                />
              </View>
            ))
          )}
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>データ</Text>
          </View>
          {/* Phase 44: 未送信キューの状態 */}
          {pendingItems.length > 0 ? (
            <>
              <Text style={styles.note}>
                未送信の変更が {pendingItems.length}{' '}
                件あります。接続が戻ると自動で送信します。
              </Text>
              {pendingItems.map((i) => (
                <Text key={i.id} style={[styles.note, { marginTop: 6 }]}>
                  ・{i.label}
                  {i.attempts > 0 ? `（${i.attempts} 回試行）` : ''}
                </Text>
              ))}
              <Btn
                label={flushing ? '送信中…' : '今すぐ送信'}
                variant="blue"
                disabled={flushing}
                onPress={doFlushQueue}
                style={{ marginTop: 14 }}
              />
            </>
          ) : null}
          {failedItems.length > 0 ? (
            <>
              <Text style={[styles.note, { marginTop: pendingItems.length ? 18 : 0 }]}>
                送信に失敗した変更が {failedItems.length}{' '}
                件あります。通信やサーバーの一時的な失敗は、アプリの再起動・復帰時に自動で再送します。
              </Text>
              {failedItems.map((i) => (
                <View key={i.id} style={{ marginTop: 8 }}>
                  <Text style={styles.note}>
                    ・{i.label}
                    {i.lastError ? `：${i.lastError}` : ''}
                  </Text>
                  <Btn
                    label="この変更を破棄"
                    variant="ghost"
                    disabled={flushing}
                    onPress={() => discardItem(i.id)}
                    style={{ marginTop: 6 }}
                  />
                </View>
              ))}
              <Btn
                label={flushing ? '送信中…' : '失敗した変更を再送'}
                variant="blue"
                disabled={flushing}
                onPress={doRetryFailed}
                style={{ marginTop: 14 }}
              />
            </>
          ) : null}
          <Text
            style={[
              styles.note,
              pendingItems.length || failedItems.length
                ? { marginTop: 18 }
                : undefined,
            ]}
          >
            予定・課題・タスク・記録・統計・月間データをすべて取り直します。時間割の予定も次に開いたときに新しくなります。ログイン状態と設定は消えません。
          </Text>
          <Btn
            label={resyncing ? '同期中…' : 'すべて再同期'}
            variant="blue"
            disabled={resyncing || clearing}
            onPress={doResyncAll}
            style={{ marginTop: 14 }}
          />
          <Text style={[styles.note, { marginTop: 18 }]}>
            表示がおかしいときに、端末に残ったキャッシュ（予定データの控えや Web の古い部品）を消します。ログイン状態と設定は消えません。
          </Text>
          <Btn
            label="キャッシュを削除"
            variant="ghost"
            disabled={resyncing || clearing}
            onPress={() => setConfirmOpen(true)}
            style={{ marginTop: 14 }}
          />
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>しずく バージョン {version}</Text>
          <Text style={styles.footerText}>
            最終更新 {fmtBuildDate(BUILD_DATE_ISO)}
          </Text>
        </View>
      </ScrollView>
      <WebPullRefreshIndicator
        refreshing={refreshing}
        pullDistance={webPull.pullDistance}
        top={insets.top}
      />

      {/* キャッシュ削除の確認（項目3: 押下前に必ず確認を出す） */}
      <Popup
        visible={confirmOpen}
        title="キャッシュを削除"
        onClose={() => setConfirmOpen(false)}
      >
        <Text style={styles.note}>
          予定データのキャッシュと、Web の場合はブラウザのキャッシュを削除します。ログイントークンと設定（トグル類）は保持されます。
        </Text>
        <DelConfirm
          text="キャッシュを削除しますか？"
          busy={clearing}
          onCancel={() => setConfirmOpen(false)}
          onGo={doClearCache}
        />
      </Popup>

      <Flash toast={toast} />
    </View>
  );
}

/**
 * 試験カウントダウン設定（Phase 49: 複数化）。
 * 試験を行リストで持ち、行タップでその場編集（保存ボタンなし、名前は
 * 入力確定で保存・日付は選択即保存）。ウィジェットには一番近い未終了の
 * 試験が出る。下に小ウィジェット風プレビューを置き、編集が即反映される。
 */
function ExamCountdownCard({ flash }: { flash: (msg: string) => void }) {
  const exams = useExamList();
  const today = todayJst();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const commitName = (e: ExamItem) => {
    const name = draftName.trim();
    if (name && name !== e.name) {
      updateExam(e.id, { name });
      void syncWidgetNow();
    } else {
      setDraftName(e.name);
    }
  };

  const startEdit = (e: ExamItem) => {
    if (editingId && editingId !== e.id) {
      const cur = exams.find((x) => x.id === editingId);
      if (cur) commitName(cur);
    }
    setEditingId(e.id);
    setDraftName(e.name);
  };

  const onAdd = () => {
    const item = addExam();
    setEditingId(item.id);
    setDraftName(item.name);
    void syncWidgetNow();
  };

  const onRemove = (e: ExamItem) => {
    removeExam(e.id);
    setEditingId(null);
    void syncWidgetNow();
    flash('試験を削除しました');
  };

  const daysLabel = (days: number) =>
    days > 0 ? `あと${days}日` : days === 0 ? '当日' : '終了';

  // プレビューは編集中の名前下書きも反映する
  const effective = exams.map((e) =>
    e.id === editingId ? { ...e, name: draftName.trim() || e.name } : e
  );
  const nearest = nearestExamItem(effective, today);
  const nearestDays = daysBetween(today, nearest.date);

  return (
    <View style={[common.card, { marginTop: 14 }]}>
      <GlassFill radius={26} />
      <View style={styles.examHead}>
        <Text style={common.cardTitle}>試験カウントダウン</Text>
        <Pressable onPress={onAdd} accessibilityLabel="試験を追加">
          <View style={styles.examAddBtn}>
            <Text style={styles.examAddText}>＋ 追加</Text>
          </View>
        </Pressable>
      </View>
      <Text style={styles.note}>
        ウィジェットには一番近い試験が出ます。変更はその場で保存されます。
      </Text>

      {exams.map((e) => {
        const days = daysBetween(today, e.date);
        const ended = days < 0;
        const isNearest = e.id === nearest.id;
        const editing = e.id === editingId;
        return (
          <View
            key={e.id}
            style={[styles.examRow, isNearest && styles.examRowNearest]}
          >
            <Pressable
              onPress={() => (editing ? setEditingId(null) : startEdit(e))}
              accessibilityLabel={`${e.name}を編集`}
            >
              <View style={styles.examRowMain}>
                <View style={styles.examRowLeft}>
                  <Text
                    style={[styles.examName, ended && styles.examEndedText]}
                    numberOfLines={1}
                  >
                    {e.name}
                  </Text>
                  <Text style={styles.examDate}>
                    {`${e.date.slice(0, 4)}年${fmtDateJa(e.date)}`}
                  </Text>
                </View>
                <View style={styles.examRowRight}>
                  <Text
                    style={[
                      styles.examDays,
                      isNearest && !ended && styles.examDaysNearest,
                      ended && styles.examEndedText,
                    ]}
                  >
                    {daysLabel(days)}
                  </Text>
                  {isNearest ? (
                    <Text style={styles.examWidgetMark}>ウィジェット表示中</Text>
                  ) : null}
                </View>
              </View>
            </Pressable>
            {editing ? (
              <View style={styles.examEdit}>
                <Input
                  value={draftName}
                  onChangeText={setDraftName}
                  onEndEditing={() => commitName(e)}
                  onBlur={() => commitName(e)}
                  onSubmitEditing={() => commitName(e)}
                  placeholder="試験名"
                  returnKeyType="done"
                />
                <View style={{ marginTop: 8 }}>
                  <DateField
                    value={e.date}
                    onChange={(d) => {
                      updateExam(e.id, { date: d });
                      void syncWidgetNow();
                    }}
                    contextLabel="試験日"
                  />
                </View>
                <View style={styles.examEditBtns}>
                  <Pressable
                    onPress={() => onRemove(e)}
                    accessibilityLabel="この試験を削除"
                  >
                    <Text style={styles.examDeleteText}>削除</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      commitName(e);
                      setEditingId(null);
                    }}
                    accessibilityLabel="編集を閉じる"
                  >
                    <Text style={styles.examDoneText}>完了</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        );
      })}

      <Text style={styles.examPreviewLabel}>ウィジェット表示</Text>
      <View style={styles.examPreview}>
        <Text style={styles.examPreviewName} numberOfLines={1}>
          {nearest.name}
        </Text>
        <Text style={styles.examPreviewDays}>{daysLabel(nearestDays)}</Text>
        <Text style={styles.examPreviewDate}>{fmtDateJa(nearest.date)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    paddingHorizontal: 14,
    paddingTop: 10,
    marginBottom: 14,
  },
  title: { fontFamily: FONT, fontSize: 17, fontWeight: '700', color: C.ink },
  note: { fontFamily: FONT, fontSize: 13, color: C.slate, lineHeight: 20 },
  footer: {
    alignItems: 'center',
    gap: 4,
    marginTop: 28,
    paddingHorizontal: 14,
  },
  footerText: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  // Phase 49: 試験カウントダウン複数化
  examHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  examAddBtn: {
    backgroundColor: 'rgba(59,91,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.18)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  examAddText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '600',
    color: C.blue,
  },
  examRow: {
    marginTop: 8,
    backgroundColor: C.glassHi,
    borderWidth: 1,
    borderColor: 'rgba(20,24,32,0.08)',
    borderRadius: 14,
    padding: 12,
  },
  examRowNearest: { borderColor: 'rgba(59,91,255,0.25)' },
  examRowMain: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  examRowLeft: { flex: 1, minWidth: 0 },
  examName: { fontFamily: FONT, fontSize: 16, color: C.ink },
  examDate: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.faint,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  examRowRight: { alignItems: 'flex-end' },
  examDays: {
    fontFamily: FONT,
    fontSize: 16,
    fontWeight: '600',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  examDaysNearest: { fontWeight: '700', color: C.blue },
  examWidgetMark: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.faint,
    marginTop: 2,
  },
  examEndedText: { color: C.faint },
  examEdit: { marginTop: 12 },
  examEditBtns: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 10,
    paddingHorizontal: 2,
  },
  examDeleteText: {
    fontFamily: FONT,
    fontSize: 14,
    color: C.red,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  examDoneText: {
    fontFamily: FONT,
    fontSize: 14,
    fontWeight: '600',
    color: C.blue,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  examPreviewLabel: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.faint,
    marginTop: 16,
  },
  examPreview: {
    marginTop: 6,
    width: 158,
    height: 158,
    backgroundColor: C.glassHi,
    borderWidth: 1,
    borderColor: 'rgba(20,24,32,0.08)',
    borderRadius: 22,
    padding: 12,
    justifyContent: 'center',
  },
  examPreviewName: { fontFamily: FONT, fontSize: 13, color: C.slate },
  examPreviewDays: {
    fontFamily: FONT,
    fontSize: 34,
    fontWeight: '700',
    color: C.ink,
    lineHeight: 40,
    fontVariant: ['tabular-nums'],
  },
  examPreviewDate: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.faint,
    marginTop: 4,
  },
});
