import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

// Web 版 App.jsx のタブアイコン（inline SVG）をそのまま react-native-svg へ移植。
// 線画: fill なし / stroke 1.8 / round cap・join、viewBox 24。
interface IconProps {
  color: string;
  size?: number;
}

function Base({
  color,
  size = 22,
  children,
}: IconProps & { children: React.ReactNode }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </Svg>
  );
}

export function HomeTabIcon(props: IconProps) {
  return (
    <Base {...props}>
      <Path d="M3.5 11 12 3.5 20.5 11" />
      <Path d="M5.5 9.3V20h13V9.3" />
      <Path d="M10 20v-5h4v5" />
    </Base>
  );
}

export function KadaiTabIcon(props: IconProps) {
  return (
    <Base {...props}>
      <Rect x={5} y={3.5} width={14} height={17} rx={2.5} />
      <Path d="M9 9.5h6M9 13.5h6" />
    </Base>
  );
}

export function CalendarTabIcon(props: IconProps) {
  return (
    <Base {...props}>
      <Rect x={4} y={5.5} width={16} height={15} rx={2.5} />
      <Path d="M4 10.5h16M8.5 3.5v4M15.5 3.5v4" />
    </Base>
  );
}

export function StatsTabIcon(props: IconProps) {
  return (
    <Base {...props}>
      <Path d="M4 20h16" />
      <Path d="M7.5 20v-5" />
      <Path d="M12 20V8" />
      <Path d="M16.5 20v-8" />
    </Base>
  );
}

/** 設定タブの歯車（feather settings を同じ線画スタイルで） */
export function SettingsTabIcon(props: IconProps) {
  return (
    <Base {...props}>
      <Circle cx={12} cy={12} r={3} />
      <Path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </Base>
  );
}

export const TAB_ICONS: Record<
  string,
  React.ComponentType<IconProps>
> = {
  index: HomeTabIcon,
  kadai: KadaiTabIcon,
  calendar: CalendarTabIcon,
  stats: StatsTabIcon,
  settings: SettingsTabIcon,
};

export const TAB_LABELS: Record<string, string> = {
  index: 'ホーム',
  kadai: '課題',
  calendar: 'カレンダー',
  stats: '統計',
  settings: '設定',
};
