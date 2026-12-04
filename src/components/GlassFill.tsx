import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { BlurView } from 'expo-blur';

/**
 * ガラス面の実ブラー（Phase 8）: ネイティブでは expo-blur の BlurView を
 * コンテナの背面いっぱいに敷き、本物のすりガラスにする。
 * Web ではコンテナ側の CSS backdrop-filter（theme.ts の glassBlur）が
 * 効いているため何も描かない。
 *
 * 使い方: ガラス面コンテナ（position: relative 相当の通常 View）の
 * 最初の子として置く。コンテナ側の半透明背景色（rgba 白）が BlurView の
 * 上に重なる形ではなく、BlurView 自体が背面をぼかし、その上にコンテナの
 * 子要素が乗る。tint='light' + intensity で Web の
 * blur(20px) saturate(140%) + rgba(255,255,255,.62) の見え方に寄せる。
 * borderRadius は BlurView 自身に overflow:'hidden' とセットで効かせる
 * （expo-blur 公式ドキュメントの注意書きどおり）。
 */
export function GlassFill({
  radius = 26,
  intensity = 55,
}: {
  radius?: number;
  intensity?: number;
}) {
  if (Platform.OS === 'web') return null;
  return (
    <BlurView
      intensity={intensity}
      tint="light"
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        { borderRadius: radius, overflow: 'hidden' },
      ]}
    />
  );
}
