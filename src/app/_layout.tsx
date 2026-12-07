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
import { getQueueItems, loadQueue, pendingOpenRecord } from '../lib/offlineQueue';
import { loadCalendarVisibility, loadPrefs } from '../lib/prefs';
import { flushOfflineQueue } from '../lib/resync';
import { C } from '../lib/theme';
import { getOpenRecord, setOpenRecordLocal } from '../lib/timerStore';
import { initWidgetSync, syncWidgetNow } from '../lib/widgetSync';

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
      // 未送信のタイマー開始が残っていれば計測中表示を復元する
      const pending = pendingOpenRecord();
      if (pending && !getOpenRecord()) setOpenRecordLocal(pending);
      await flushOfflineQueue();
      await ensureMorningNotifyPermissionOnce();
      await refreshMorningNotification();
      // Phase 45: ウィジェット／バッジ／Live Activity を最新化する
      await syncWidgetNow();
    })();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        void flushOfflineQueue();
        void refreshMorningNotification();
        void syncWidgetNow();
      }
    });
    const timer = setInterval(() => {
      if (getQueueItems().some((i) => i.status === 'pending')) {
        void flushOfflineQueue();
      }
    }, 60000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [token]);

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
