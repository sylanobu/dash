import React, { useCallback, useEffect, useState } from 'react';
import {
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
  getNotifyPermission,
  refreshMorningNotification,
  requestNotifyPermission,
  useMorningNotifyState,
} from '../lib/morningNotify';
import {
  BadgePermissionState,
  ensureBadgePermission,
  getBadgePermissionState,
  syncWidgetNow,
} from '../lib/widgetSync';
import {
  discardItem,
  retryFailed,
  useOfflineQueue,
} from '../lib/offlineQueue';
import { flushOfflineQueue, requestResync, useResyncHandler } from '../lib/resync';
import { clearAppCache } from '../lib/cacheClear';
import { mondayOf, todayJst } from '../lib/date';
import {
  isCalendarHidden,
  setCalendarHidden,
  setPref,
  useHiddenCalendars,
  usePref,
  useShownCalendars,
} from '../lib/prefs';
import { C, FONT, common } from '../lib/theme';
import { Popup, SwitchRow } from './fields';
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  // Phase 45: アイコンバッジ（今日の残りタスク数）
  const badgeOn = usePref('badge');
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
              label="バッジ表示"
              value={badgeOn}
              onChange={(v) => void onBadgeToggle(v)}
            />
          </View>
          <Text style={[styles.note, { marginTop: 10 }]}>
            アプリのアイコンに今日の残りタスク数を表示します。ウィジェットはホーム画面を長押し→「＋」から追加でき、チェックでタスク完了、再生ボタンでタイマーを直接開始できます。学習タイマーを開始するとロック画面に経過時間が出ます（アプリ版のみ）。
            {badgeOn && badgeState === 'denied'
              ? ' 通知が許可されていないため、バッジは表示されません。iOS の設定→通知→Muse Dash から許可してください。'
              : badgeOn && badgeState === 'badgeOff'
                ? ' iOS の設定でバッジがオフになっています。設定→通知→Muse Dash で「バッジ」をオンにしてください。'
                : badgeOn && badgeState === 'undetermined'
                  ? ' バッジ表示には通知の許可が必要です。'
                  : ''}
          </Text>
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
                送信に失敗した変更が {failedItems.length} 件あります。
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
          <Text style={styles.footerText}>Muse Dash バージョン {version}</Text>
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
});
