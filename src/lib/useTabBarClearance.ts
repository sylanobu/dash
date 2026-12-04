import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

// 浮いたタブバー（absolute 配置）にコンテンツ末尾が隠れないための下余白。
// Web 版 .layout の `padding-bottom: calc(96px + env(safe-area-inset-bottom))`
// （モバイル時）と同じ。PC 幅（左レール）ではバーが横にいるので従来値を使う。
export function useTabBarClearance(wideValue: number): number {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return width >= 820 ? wideValue : 96 + insets.bottom;
}
