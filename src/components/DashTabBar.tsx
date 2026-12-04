/* eslint-disable react-hooks/immutability -- Reanimated の SharedValue への代入はこの部品の正規のパターン */
import React, { useEffect, useRef, useState } from 'react';
import { LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import type { BottomTabBarProps } from 'expo-router/js-tabs';
import { PILL_SPRING } from '../lib/anim';
import { C, FONT, glassBlur } from '../lib/theme';
import { GlassFill } from './GlassFill';
import { TAB_ICONS, TAB_LABELS } from './TabIcons';

// Web 版のタブバー/左レールを RN で再現（寸法は Web の index.css が正）:
// - スマホ幅: position:fixed で浮いた下部ガラスバー（アイコンのみ）+ 白ピルがスライド
//   .tabbar: left/right 10px、bottom calc(10px + safe-area)、radius 999px、
//   背景 rgba(255,255,255,.72)、border rgba(255,255,255,.75)、padding 5px、gap 2px、
//   box-shadow = --glass-shadow（0 8px 32px rgba(15,23,42,.05)）
// - PC 幅: 左レールは浮いた角丸カード（アイコン+タイトル）+ 白ピルが縦にスライド
//   .tabs: 幅 168px（.layout の第1カラム）、左マージン 14px（.layout の padding）、
//   コンテンツとの間隔 24px（.layout の gap）、sticky top 20px、radius 30px、
//   背景 rgba(255,255,255,.5)、padding 5px、項目 min-height 52px
const RAIL_ITEM_H = 52;
const BAR_ITEM_H = 48;

export default function DashTabBar(
  props: BottomTabBarProps & { wide: boolean }
) {
  const { state, descriptors, emitter, navigateToTab, insets, wide } = props;
  const routes = state.routes;
  const [barW, setBarW] = useState(0);
  const pillX = useSharedValue(0);
  const pillY = useSharedValue(0);
  const laidOut = useRef(false);

  // バーの内寸から1セグメント分の幅と移動量を出す（padding 5・gap 2）
  const itemW =
    barW > 0 ? (barW - 10 - 2 * (routes.length - 1)) / routes.length : 0;
  const stepX = itemW > 0 ? itemW + 2 : 0;

  useEffect(() => {
    if (!laidOut.current) return;
    if (wide) {
      pillY.value = withSpring(state.index * RAIL_ITEM_H, PILL_SPRING);
    } else if (stepX > 0) {
      pillX.value = withSpring(state.index * stepX, PILL_SPRING);
    }
  }, [state.index, wide, stepX, pillX, pillY]);

  const onBarLayout = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    setBarW(w);
    if (!laidOut.current) {
      laidOut.current = true;
      const iw = (w - 10 - 2 * (routes.length - 1)) / routes.length;
      pillX.value = state.index * (iw + 2);
      pillY.value = state.index * RAIL_ITEM_H;
    }
  };

  // Phase 13（項目B）: PC レールには onLayout が無く laidOut が立たないため、
  // useEffect のガードでピルの spring が永久に発火せず、PC ではピルが
  // 初期タブから一切動かなかった。レールは幅計測が不要（項目高は定数）
  // なので、初回レイアウトで laidOut を立てて現在位置を即置する。
  const onRailLayout = () => {
    if (!laidOut.current) {
      laidOut.current = true;
      pillY.value = state.index * RAIL_ITEM_H;
    }
  };

  const pillStyle = useAnimatedStyle(() =>
    wide
      ? { transform: [{ translateY: pillY.value }] }
      : { transform: [{ translateX: pillX.value }] }
  );

  const renderItem = (route: (typeof routes)[number], i: number) => {
    const focused = state.index === i;
    const options = descriptors[route.key]?.options;
    const label =
      (typeof options?.title === 'string' && options.title) ||
      TAB_LABELS[route.name] ||
      route.name;
    const Icon = TAB_ICONS[route.name];
    const color = focused ? C.text : C.muted;
    const onPress = () => {
      const event = emitter.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      });
      if (!focused && !event.defaultPrevented) {
        navigateToTab(route.key);
      }
    };
    const onLongPress = () => {
      emitter.emit({ type: 'tabLongPress', target: route.key });
    };
    return (
      <Pressable
        key={route.key}
        onPress={onPress}
        onLongPress={onLongPress}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: focused }}
        style={wide ? styles.railItem : styles.barItem}
      >
        {Icon ? <Icon color={color} size={21} /> : null}
        {wide ? (
          <Text style={[styles.railLabel, { color }]}>{label}</Text>
        ) : null}
      </Pressable>
    );
  };

  if (wide) {
    return (
      <View style={[styles.railOuter, { paddingTop: insets.top + 20 }]}>
        <View
          style={[
            styles.railBox,
            { height: routes.length * RAIL_ITEM_H + 10 },
          ]}
          onLayout={onRailLayout}
        >
          <GlassFill radius={30} intensity={60} />
          <Animated.View
            style={[styles.railPill, { height: RAIL_ITEM_H }, pillStyle]}
          />
          {routes.map(renderItem)}
        </View>
      </View>
    );
  }

  return (
    <View
      style={[styles.barOuter, { paddingBottom: 10 + insets.bottom }]}
      pointerEvents="box-none"
    >
      <View style={styles.barBox} onLayout={onBarLayout}>
        <GlassFill radius={999} intensity={60} />
        {itemW > 0 ? (
          <Animated.View
            style={[styles.barPill, { width: itemW }, pillStyle]}
          />
        ) : null}
        {routes.map(renderItem)}
      </View>
    </View>
  );
}

// Web の --glass-shadow: 0 8px 32px rgba(15,23,42,.05)（RN の shadow に近似）
const glassShadow = {
  shadowColor: '#0F172A',
  shadowOffset: { width: 0, height: 8 },
  shadowOpacity: 0.05,
  shadowRadius: 32,
  elevation: 8,
} as const;

// Web の --glass-border: rgba(255,255,255,.75)
const GLASS_BORDER = 'rgba(255,255,255,0.75)';

const styles = StyleSheet.create({
  // ---- スマホ: 下部バー（画面に固定で浮く。周囲は透過しコンテンツが下を流れる） ----
  barOuter: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 10,
  },
  barBox: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.72)',
    borderWidth: 1,
    borderColor: GLASS_BORDER,
    borderRadius: 999,
    padding: 5,
    gap: 2,
    ...glassShadow,
    ...glassBlur,
  },
  barPill: {
    position: 'absolute',
    top: 5,
    bottom: 5,
    left: 5,
    backgroundColor: '#fff',
    borderRadius: 999,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 2,
  },
  barItem: {
    flex: 1,
    height: BAR_ITEM_H,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  // ---- PC: 左レール（浮いた角丸カード。外側は地色で画面と同化させる） ----
  railOuter: {
    // 14（左マージン）+ 168（カード幅）+ 24（コンテンツとの間隔）
    width: 206,
    backgroundColor: C.bg,
    paddingLeft: 14,
    paddingRight: 24,
    justifyContent: 'flex-start',
  },
  railBox: {
    backgroundColor: 'rgba(255,255,255,0.5)',
    borderWidth: 1,
    borderColor: GLASS_BORDER,
    borderRadius: 30,
    padding: 5,
    ...glassShadow,
    ...glassBlur,
  },
  railPill: {
    position: 'absolute',
    top: 5,
    left: 5,
    right: 5,
    backgroundColor: '#fff',
    borderRadius: 999,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 2,
  },
  railItem: {
    height: RAIL_ITEM_H,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 10,
    gap: 9,
    borderRadius: 999,
    zIndex: 1,
  },
  railLabel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
  },
});
