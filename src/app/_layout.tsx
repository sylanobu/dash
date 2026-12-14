import 'react-native-gesture-handler';
import React, { useEffect } from 'react';
import { ActivityIndicator, AppState, Platform, View } from 'react-native';
import * as Updates from 'expo-updates';
import { Stack, useRouter, useSegments } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '../lib/AuthContext';
import { hydrateCalCache, initCalendarSource } from '../lib/calStore';
import {
  ensureMorningNotifyPermissionOnce,
  installNotificationHandler,
  refreshMorningNotification,
} from '../lib/morningNotify';
import { syncBackgroundCheckSettings } from '../lib/bgCheck';
import {
  ensureDeadlineNotifyPermissionOnce,
  refreshDeadlineNotifications,
} from '../lib/deadlineNotify';
import {
  loadQueue,
  pendingOpenRecord,
  prepareAutoRetry,
} from '../lib/offlineQueue';
import { loadCalendarVisibility, loadPrefs } from '../lib/prefs';
import { fetchStatsWithCache } from '../lib/dataCache';
import { flushOfflineQueue, requestResync } from '../lib/resync';
import { flushClientLogQueue, reportLaunchPing } from '../lib/api';
import { C } from '../lib/theme';
import { ErrorBoundary } from '../components/ErrorBoundary';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { resumeLegacyPausedIfNeeded } from '../lib/timerOps';
import { loadTimerSession } from '../lib/timerStore';
import {
  consumeOpenAddTaskRequest,
  consumeOpenAddTaskRequestServer,
  initWidgetSync,
  syncWidgetNow,
} from '../lib/widgetSync';

function Gate() {
  const { token, ready } = useAuth();
  const segments = useSegments();
  const router = useRouter();

  useEffect(() => {
    if (!ready) return;
    const onLogin = segments[0] === 'login';
    if (!token && !onLogin) router.replace('/login');
    else if (token && onLogin) router.replace('/(tabs)');
  }, [token, ready, segments, router]);

  // Phase 44: ログイン後のオフラインキュー送信・朝の通知の張り直し。
  // フォアグラウンド復帰と定期リトライでも駆動する。
  useEffect(() => {
    if (!token) return;
    void (async () => {
      try {
      // 前回までの例外報告を先に送る（報告経路の確認を兼ねて起動も1件送る）
      reportLaunchPing();
      await flushClientLogQueue().catch(() => {});
      await loadQueue();
      // 永続化したタイマーセッションを復元し、未送信のタイマー開始が
      // 残っていれば計測中表示へ寄せる（一時停止は廃止済みで、
      // 過去の一時停止セッションは loadTimerSession が再開へ変換する）
      await loadTimerSession(pendingOpenRecord());
      await resumeLegacyPausedIfNeeded();
      await flushOfflineQueue();
      // Phase 52: 統計を先読みしてキャッシュを温める（統計タブの初回表示を即時に）
      void fetchStatsWithCache().catch(() => {});
      // 設定読み込み前に既定値（ON）で通知を張らない
      await loadPrefs();
      await ensureMorningNotifyPermissionOnce();
      await refreshMorningNotification();
      // Phase 46: 締切リマインダー（前日7:00）を張り直す
      await ensureDeadlineNotifyPermissionOnce();
      await refreshDeadlineNotifications();
      // Phase 46: BG 定期チェックのリクエストを張り直す
      syncBackgroundCheckSettings();
      // Phase 45: ウィジェット／バッジ／Live Activity を最新化する
      await syncWidgetNow();
      // Phase 46: コントロールセンターの「課題追加」から開かれたら追加フォームへ
      if (
        consumeOpenAddTaskRequest() ||
        (await consumeOpenAddTaskRequestServer())
      ) {
        router.navigate({
          pathname: '/(tabs)/kadai',
          params: { add: '1' },
        });
      }
      } catch {
        /* 起動時処理の失敗でアプリを止めない */
      }
    })();
    // 受信側: フォアグラウンド復帰時は手動再読み込みなしで最新化する。
    // 短時間の出入りで取得を繰り返さないよう 30 秒に1回まで
    let lastForegroundResyncAt = 0;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        void flushClientLogQueue().catch(() => {});
        if (prepareAutoRetry(true)) void flushOfflineQueue();
        const now = Date.now();
        if (now - lastForegroundResyncAt >= 30000) {
          lastForegroundResyncAt = now;
          void requestResync('all').catch(() => {});
        }
        void refreshMorningNotification();
        void refreshDeadlineNotifications();
        syncBackgroundCheckSettings();
        void syncWidgetNow();
        if (consumeOpenAddTaskRequest()) {
          router.navigate({
            pathname: '/(tabs)/kadai',
            params: { add: '1' },
          });
        } else {
          // サーバー取得方式: ウィジェットの課題追加要求はサーバー経由でも届く
          void consumeOpenAddTaskRequestServer().then((requested) => {
            if (requested) {
              router.navigate({
                pathname: '/(tabs)/kadai',
                params: { add: '1' },
              });
            }
          });
        }
      }
    });
    // 送信側: 未送信が残っている間、間隔を空けて自動送信する
    // （失敗として確定した分も、直る見込みのあるものは自動で戻す）
    const timer = setInterval(() => {
      if (prepareAutoRetry()) void flushOfflineQueue();
    }, 15000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [token, router]);

  if (!ready) {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: C.bg,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ActivityIndicator color={C.blue} />
      </View>
    );
  }
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="login" />
    </Stack>
  );
}

export default function RootLayout() {
  // Phase 52: OTA 更新をその場で適用する。既定ではダウンロード済み更新が
  // 次回起動まで適用されず、「再起動したのに直っていない」状態になっていた。
  // 起動時とフォアグラウンド復帰時に確認し、新しければ取得して即再読み込みする。
  useEffect(() => {
    if (Platform.OS === 'web' || !Updates.isEnabled) return;
    let cancelled = false;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const r = await Updates.checkForUpdateAsync();
        if (!r.isAvailable || cancelled) return;
        const f = await Updates.fetchUpdateAsync();
        if (!f.isNew || cancelled) return;
        // 再読み込みループ防止: 同じ更新で短時間に再読み込みを繰り返さない。
        // 取得した更新は次回起動でも適用されるため、ここで見送っても届く。
        const updateId = f.manifest?.id ?? 'unknown';
        const KEY = 'ota_reload_attempt_v1';
        try {
          const raw = await AsyncStorage.getItem(KEY);
          const prev = raw ? (JSON.parse(raw) as { id: string; at: number }) : null;
          if (prev && prev.id === updateId && Date.now() - prev.at < 10 * 60 * 1000) {
            return;
          }
          await AsyncStorage.setItem(KEY, JSON.stringify({ id: updateId, at: Date.now() }));
        } catch {
          /* 記録できなければ通常どおり再読み込みする */
        }
        if (!cancelled) await Updates.reloadAsync();
      } catch {
        /* 取得できなければ次回起動・復帰で再試行する */
      } finally {
        checking = false;
      }
    };
    // 起動直後の描画を優先し、少し置いてから確認する
    const timer = setTimeout(() => void check(), 1500);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void check();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, []);

  useEffect(() => {
    try {
      // Phase 44: 朝の通知のハンドラを早めに付ける
      installNotificationHandler();
    } catch {
      /* 通知ハンドラの失敗で起動を止めない */
    }
    try {
      // Phase 45: タイマー変化へのウィジェット追従を開始する
      initWidgetSync();
    } catch {
      /* ウィジェット同期の失敗で起動を止めない */
    }
    void (async () => {
      try {
        // ハプティクス/サウンド設定の読み込み（既定 ON、読めたら反映）
        await loadPrefs();
        await loadCalendarVisibility();
        // Phase 11: 前回のカレンダーキャッシュを復元し、開いてすぐ描けるようにする
        await hydrateCalCache();
        // Phase 44: カレンダーの取得元（Worker / EventKit）を解決する。
        // キャッシュの取得元と食い違えば破棄して取り直す
        await initCalendarSource();
      } catch {
        /* 起動時処理の失敗でアプリを止めない */
      }
    })();
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AuthProvider>
          <ErrorBoundary label="root">
            <Gate />
          </ErrorBoundary>
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
