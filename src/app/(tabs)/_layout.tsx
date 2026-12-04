import React from 'react';
import { useWindowDimensions } from 'react-native';
import { Tabs } from 'expo-router';
import DashTabBar from '../../components/DashTabBar';

// ホーム/課題/カレンダー/統計の4タブ + 設定（ユーザー指定で追加した5タブ目）。
// 時間割はタブではなく、カレンダータブの週間カードから全画面で開く。
// 820px 未満: 下部ガラスバー（アイコンのみ+スライドピル）
// 820px 以上: 左レール（アイコン+タイトル、tabBarPosition: 'left'）
export default function TabsLayout() {
  const { width } = useWindowDimensions();
  const wide = width >= 820;
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarPosition: wide ? 'left' : 'bottom',
      }}
      tabBar={(props) => <DashTabBar {...props} wide={wide} />}
    >
      <Tabs.Screen name="index" options={{ title: 'ホーム' }} />
      <Tabs.Screen name="kadai" options={{ title: '課題' }} />
      <Tabs.Screen name="calendar" options={{ title: 'カレンダー' }} />
      <Tabs.Screen name="stats" options={{ title: '統計' }} />
      <Tabs.Screen name="settings" options={{ title: '設定' }} />
    </Tabs>
  );
}
