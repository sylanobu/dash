import 'react-native-gesture-handler';
import React, { useEffect } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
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
import { flushOfflineQueue, requestResync } from '../lib/resync';
import { C } from '../lib/theme';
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
      await loadQueue();
      // Phase 46: 永続化したタイマーセッション（一時停止含む）を復元し、
      // 未送信のタイマー開始が残っていれば計測中表示へ寄せる
      await loadTimerSession(pendingOpenRecord());
      await flushOfflineQueue();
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
    })();
    // 受信側: フォアグラウンド復帰時は手動再読み込みなしで最新化する。
    // 短時間の出入りで取得を繰り返さないよう 30 秒に1回まで
    let lastForegroundResyncAt = 0;
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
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
  useEffect(() => {
    // Phase 44: 朝の通知のハンドラを早めに付ける
    installNotificationHandler();
    // Phase 45: タイマー変化へのウィジェット追従を開始する
    initWidgetSync();
    void (async () => {
      // ハプティクス/サウンド設定の読み込み（既定 ON、読めたら反映）
      await loadPrefs();
      await loadCalendarVisibility();
      // Phase 11: 前回のカレンダーキャッシュを復元し、開いてすぐ描けるようにする
      await hydrateCalCache();
      // Phase 44: カレンダーの取得元（Worker / EventKit）を解決する。
      // キャッシュの取得元と食い違えば破棄して取り直す
      await initCalendarSource();
    })();
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AuthProvider>
          <Gate />
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
