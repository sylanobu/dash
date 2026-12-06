import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  GestureResponderEvent,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { C, FONT } from '../lib/theme';

/**
 * Phase 42: Web 用の引っ張り再同期。
 *
 * react-native-web の RefreshControl は表示だけの no-op で、
 * onRefresh が呼ばれない。そのため Web では ScrollView のタッチを
 * 自前で見て、上端から下へ引っ張ったときだけ再同期する。
 * ネイティブは標準 RefreshControl に任せ、ここでは何もしない。
 * 時間割ページには付けない（ドラッグ等のジェスチャ競合回避）。
 */
const PULL_THRESHOLD = 72;
const PULL_MAX = 110;

function touchPoint(event: GestureResponderEvent): { x: number; y: number } {
  const native = event.nativeEvent as unknown as {
    pageX?: number;
    pageY?: number;
    touches?: { pageX: number; pageY: number }[];
    changedTouches?: { pageX: number; pageY: number }[];
  };
  const touch = native.touches?.[0] || native.changedTouches?.[0];
  return {
    x: native.pageX ?? touch?.pageX ?? 0,
    y: native.pageY ?? touch?.pageY ?? 0,
  };
}

export function useWebPullToRefresh(
  onRefresh: () => Promise<void> | void,
  refreshing: boolean
) {
  const [pullDistance, setPullDistance] = useState(0);
  const startRef = useRef<{ x: number; y: number; scrollTop: number } | null>(
    null
  );
  const triggeredRef = useRef(false);

  const reset = useCallback(() => {
    startRef.current = null;
    triggeredRef.current = false;
    setPullDistance(0);
  }, []);

  const onTouchStart = useCallback(
    (event: GestureResponderEvent) => {
      if (Platform.OS !== 'web' || refreshing) return;
      const target = event.target as unknown as {
        tagName?: string;
        closest?: (selector: string) => unknown;
      };
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.closest?.('input, textarea, [contenteditable="true"]')
      ) {
        startRef.current = null;
        return;
      }
      const currentTarget = event.currentTarget as unknown as {
        scrollTop?: number;
      };
      const point = touchPoint(event);
      startRef.current = {
        x: point.x,
        y: point.y,
        scrollTop: currentTarget?.scrollTop || 0,
      };
      triggeredRef.current = false;
    },
    [refreshing]
  );

  const onTouchMove = useCallback(
    (event: GestureResponderEvent) => {
      if (Platform.OS !== 'web' || refreshing || !startRef.current) return;
      const start = startRef.current;
      if (start.scrollTop > 0) return;
      const point = touchPoint(event);
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy)) {
        reset();
        return;
      }
      if (dy <= 0) {
        setPullDistance(0);
        return;
      }
      event.preventDefault?.();
      setPullDistance(Math.min(PULL_MAX, dy * 0.55));
    },
    [refreshing, reset]
  );

  const onTouchEnd = useCallback(() => {
    if (Platform.OS !== 'web' || refreshing || !startRef.current) {
      reset();
      return;
    }
    const shouldRefresh = pullDistance >= PULL_THRESHOLD * 0.55;
    reset();
    if (!shouldRefresh || triggeredRef.current) return;
    triggeredRef.current = true;
    // 引っ張り終わりの click が下のボタン／行へ届かないようにする
    if (typeof window !== 'undefined') {
      const suppressClick = (clickEvent: MouseEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
      };
      window.addEventListener('click', suppressClick, {
        capture: true,
        once: true,
      });
      window.setTimeout(() => {
        window.removeEventListener('click', suppressClick, true);
        triggeredRef.current = false;
      }, 350);
    }
    void onRefresh();
  }, [onRefresh, pullDistance, refreshing, reset]);

  if (Platform.OS !== 'web') {
    return { pullDistance: 0, touchHandlers: {} };
  }
  return {
    pullDistance,
    touchHandlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: reset,
    },
  };
}

export function WebPullRefreshIndicator({
  refreshing,
  pullDistance,
  top,
}: {
  refreshing: boolean;
  pullDistance: number;
  top: number;
}) {
  if (Platform.OS !== 'web' || (!refreshing && pullDistance <= 4)) return null;
  const ready = pullDistance >= PULL_THRESHOLD * 0.55;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.wrap,
        {
          top: top + 8,
          opacity: refreshing ? 1 : Math.min(1, pullDistance / 36),
          transform: [
            { translateY: refreshing ? 0 : Math.min(28, pullDistance * 0.45) },
          ],
        },
      ]}
    >
      <View style={styles.pill}>
        {refreshing ? (
          <ActivityIndicator color={C.blue} size="small" />
        ) : null}
        <Text style={styles.text}>
          {refreshing ? '再同期中' : ready ? '離して再同期' : '引っ張って再同期'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 50,
  },
  pill: {
    minHeight: 34,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderWidth: 1,
    borderColor: 'rgba(20,24,32,0.10)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    shadowColor: '#0F172A',
    shadowOpacity: 0.14,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
  },
  text: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '600',
    color: C.slate,
  },
});
