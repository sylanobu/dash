import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PILL_SPRING } from '../lib/anim';
import { DashTask, taskLabelParts } from '../lib/api';
import { hapticLight } from '../lib/haptics';
import { C, FONT, common, pillShadow } from '../lib/theme';

/* ================= アイコン（Web 版 App.jsx の inline SVG をそのまま移植） ================= */

interface IconProps {
  color?: string;
  size?: number;
}

/** チェックマーク（.cbox svg / .sel-opt .ck と同じパス） */
export function CheckIcon({
  color = '#fff',
  size = 14,
  strokeWidth = 3.2,
}: IconProps & { strokeWidth?: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M4.5 12.5l5 5L19.5 7" />
    </Svg>
  );
}

/** 再生（.play-btn: fill の三角 13px） */
export function PlayIcon({ color = C.blue, size = 13 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M8 5.5v13l11-6.5z" />
    </Svg>
  );
}

/** 編集ペン（.edit-btn: Material の鉛筆パス fill 15px） */
export function PencilIcon({ color = C.slate, size = 15 }: IconProps) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.84-1.83z" />
    </Svg>
  );
}

/** プラス（.add-btn: stroke 2.4） */
export function PlusIcon({ color = '#fff', size = 16 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
    >
      <Path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

/** ×（.edit-close） */
export function XIcon({
  color = C.ink,
  size = 15,
  strokeWidth = 2.4,
}: IconProps & { strokeWidth?: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    >
      <Path d="M5 5l14 14" />
      <Path d="M19 5L5 19" />
    </Svg>
  );
}

/** カレンダー週ナビ左（.cal-nav-btn: 15px stroke 2.4） */
export function ChevronLeftIcon({ color = C.ink, size = 15 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M15 5l-7 7 7 7" />
    </Svg>
  );
}

/** カレンダー週ナビ右 */
export function ChevronRightIcon({ color = C.ink, size = 15 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M9 5l7 7-7 7" />
    </Svg>
  );
}

/** 月カレンダーの前月（.mcal-nav: 16px stroke 2.4） */
export function McalPrevIcon({ color = C.slate, size = 16 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M14.5 5.5L8 12l6.5 6.5" />
    </Svg>
  );
}

/** 月カレンダーの次月 */
export function McalNextIcon({ color = C.slate, size = 16 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M9.5 5.5L16 12l-6.5 6.5" />
    </Svg>
  );
}

/** 日付フィールドのカレンダー（.date-field svg: 18px stroke 2） */
export function CalendarFieldIcon({ color = C.slate, size = 18 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Rect x={3} y={4.5} width={18} height={17} rx={3} />
      <Path d="M3 9.5h18" />
      <Path d="M8 2.5v4" />
      <Path d="M16 2.5v4" />
    </Svg>
  );
}

/** 時刻フィールドの時計（.time-field svg: 16px stroke 2） */
export function ClockFieldIcon({ color = C.slate, size = 16 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
    >
      <Circle cx={12} cy={12} r={9} />
      <Path d="M12 7v5l3 2" />
    </Svg>
  );
}

/** プルダウンのシェブロン（.selfield .sf-chev: 18px stroke 2） */
export function ChevronDownIcon({ color = C.slate, size = 18 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="m6 9 6 6 6-6" />
    </Svg>
  );
}

/** 日付ピッカー（DayPicker）の前月/次月（.rdp-chevron: fill 18px） */
export function PickerChevronIcon({
  color = C.slate,
  size = 18,
  dir,
}: IconProps & { dir: 'prev' | 'next' }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      {dir === 'prev' ? (
        <Path d="M15.7 4.3a1 1 0 0 1 0 1.4L9.4 12l6.3 6.3a1 1 0 1 1-1.4 1.4l-7-7a1 1 0 0 1 0-1.4l7-7a1 1 0 0 1 1.4 0z" />
      ) : (
        <Path d="M8.3 4.3a1 1 0 0 0 0 1.4L14.6 12l-6.3 6.3a1 1 0 1 0 1.4 1.4l7-7a1 1 0 0 0 0-1.4l-7-7a1 1 0 0 0-1.4 0z" />
      )}
    </Svg>
  );
}

/** ヘッダーの時計（.streak svg: 17px stroke 2、色は slate） */
export function StreakClockIcon({ color = C.slate, size = 17 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Circle cx={12} cy={12} r={9} />
      <Path d="M12 7v5l3 2" />
    </Svg>
  );
}

/** フォーカスモード（.icon-btn の隅＋中心円: Web 版 TimerCard の SVG そのまま） */
export function FocusIcon({ color = C.ink, size = 18 }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M3 7V5a2 2 0 0 1 2-2h2" />
      <Path d="M17 3h2a2 2 0 0 1 2 2v2" />
      <Path d="M21 17v2a2 2 0 0 1-2 2h-2" />
      <Path d="M7 21H5a2 2 0 0 1-2-2v-2" />
      <Circle cx={12} cy={12} r={3} />
    </Svg>
  );
}

/* ================= チェックボックス（.cbox） ================= */

const AnimatedCheckPath = Animated.createAnimatedComponent(Path);
const CHECK_LEN = 21.6; // M4.5 12.5 l5 5 L19.5 7 の全長

/**
 * Web の .cbox: 26px 円 / 1.5px ボーダー rgba(20,24,32,.3) / 地 rgba(255,255,255,.6)、
 * on は charcoal 塗り + 白チェック（svg 14px・stroke 3.2）。
 * アニメーションは Web 由来: 本体 scale のポップ + チェックは pathLength で描く。
 * Phase 11（項目4）でポップを 1.15 → 1.07 に弱化した（Web との意図的な差分）。
 * sq は .cbox.sq（30px・角丸9）、sqSm は .mt 内（26px・角丸8）。
 * Phase 16（ユーザー決定）: TaskRow は全画面で sqSm（四角 26px・角丸8）に
 * 統一した。'round' は Web 忠実化のために残してあるが TaskRow では使わない
 * （parity 監査で丸に戻さないこと — Web との意図的な差分）。
 */
export function CheckBox({
  done,
  variant = 'round',
}: {
  done: boolean;
  variant?: 'round' | 'sq' | 'sqSm';
}) {
  const scale = useSharedValue(1);
  const draw = useSharedValue(done ? 1 : 0);
  const prev = useRef(done);
  useEffect(() => {
    if (done && !prev.current) {
      // Phase 11（項目4）: 完了ポップも弱化（1.15 → 1.07、時間も短縮）
      scale.value = withSequence(
        withTiming(1.07, { duration: 110 }),
        withTiming(1, { duration: 150 })
      );
      draw.value = withTiming(1, {
        duration: 180,
        easing: Easing.out(Easing.quad),
      });
    } else if (!done && prev.current) {
      draw.value = 0;
    }
    prev.current = done;
  }, [done, scale, draw]);
  const anim = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));
  const pathProps = useAnimatedProps(() => ({
    strokeDashoffset: CHECK_LEN * (1 - draw.value),
  }));
  const size =
    variant === 'round' ? styles.cbox : variant === 'sq' ? styles.cboxSq : styles.cboxSqSm;
  return (
    <Animated.View style={[size, done && styles.cboxOn, anim]}>
      <Svg
        width={14}
        height={14}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#fff"
        strokeWidth={3.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <AnimatedCheckPath
          d="M4.5 12.5l5 5L19.5 7"
          strokeDasharray={CHECK_LEN}
          animatedProps={pathProps}
        />
      </Svg>
    </Animated.View>
  );
}

/* ================= ボタン（.btn 系） ================= */

/** Web の whileTap（ボタン .97 / アイコンボタン .9）を再現する押下スケール */
export function ScaleBtn({
  scaleTo = 0.97,
  disabled,
  onPress,
  style,
  label,
  children,
}: {
  scaleTo?: number;
  disabled?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  label?: string;
  children: React.ReactNode;
}) {
  const sc = useSharedValue(1);
  const onPressIn = () => {
    sc.value = withTiming(scaleTo, { duration: 90 });
  };
  const onPressOut = () => {
    sc.value = withTiming(1, { duration: 130 });
  };
  const anim = useAnimatedStyle(() => ({
    transform: [{ scale: sc.value }],
  }));
  return (
    <Animated.View style={[anim, style]}>
      <Pressable
        disabled={disabled}
        onPress={onPress}
        accessibilityLabel={label}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
      >
        {children}
      </Pressable>
    </Animated.View>
  );
}

export function Btn({
  label,
  variant = 'dark',
  small,
  disabled,
  onPress,
  style,
}: {
  label: string;
  variant?: 'dark' | 'blue' | 'ghost' | 'line';
  small?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const base = small
    ? common.btnSmall
    : variant === 'blue'
      ? common.btnBlue
      : variant === 'ghost'
        ? common.btnGhost
        : variant === 'line'
          ? common.btnLine
          : common.btn;
  const textStyle = small
    ? common.btnSmallText
    : variant === 'ghost'
      ? common.btnGhostText
      : variant === 'line'
        ? common.btnLineText
        : common.btnText;
  return (
    <ScaleBtn disabled={disabled} onPress={onPress} style={style}>
      <View style={[base, disabled && { opacity: 0.4 }]}>
        <Text style={textStyle}>{label}</Text>
      </View>
    </ScaleBtn>
  );
}

/* ================= タスク行（.trow） ================= */

export type MetaPart = {
  key: string;
  text: string;
  kind?: 'plain' | 'over' | 'ai';
};

/**
 * Web の TaskRow: 行全体タップでトグル、右に play-btn → edit-btn。
 * small は .mt（月リスト）寸法: padding 11px、cbox 26px 角丸8、title 14px、ボタン 31px。
 */
export function TaskRow({
  task,
  meta,
  small,
  onToggle,
  onStart,
  onEdit,
}: {
  task: DashTask;
  meta?: MetaPart[] | null;
  small?: boolean;
  onToggle: (t: DashTask) => void;
  onStart?: (t: DashTask) => void;
  onEdit?: (t: DashTask) => void;
}) {
  const { pre, title } = taskLabelParts(task);
  return (
    <Pressable
      style={[styles.trow, small && styles.trowMt]}
      onPress={() => {
        // Phase 10: 完了チェックのときだけ軽い触覚
        if (!task.done) hapticLight();
        onToggle(task);
      }}
    >
      {/* Phase 16（ユーザー決定 2026-12-04）: チェックは全画面で四角に統一。
          Web はホーム=丸・課題=四角だが、画面ごとに違うのが変という本人の
          明言により意図的に差分とする。サイズは従来どおり 26px（sqSm・
          角丸8）で、余白・チェック描画アニメーションは変えない */}
      <CheckBox done={task.done} variant="sqSm" />
      <View style={styles.tmain}>
        <Text
          style={[
            styles.ttitle,
            small && styles.ttitleMt,
            task.done && styles.ttitleDone,
          ]}
        >
          {pre ? (
            <>
              <Text style={styles.tmat}>{pre}</Text>
              <Text style={styles.tsep}> | </Text>
              {title}
            </>
          ) : (
            title
          )}
        </Text>
        {meta && meta.length > 0 ? (
          <View style={[styles.tmeta, small && styles.tmetaMt]}>
            {meta.map((p) =>
              p.kind === 'over' ? (
                <Text key={p.key} style={styles.mOver}>
                  {p.text}
                </Text>
              ) : p.kind === 'ai' ? (
                <Text key={p.key} style={styles.mAi}>
                  {p.text}
                </Text>
              ) : (
                <Text
                  key={p.key}
                  style={[styles.tmetaText, small && styles.tmetaTextMt]}
                >
                  {p.text}
                </Text>
              )
            )}
          </View>
        ) : null}
      </View>
      {onStart && !task.done ? (
        <ScaleBtn
          scaleTo={0.9}
          onPress={() => onStart(task)}
          label="このタスクのタイマーを開始"
        >
          <View style={[styles.playBtn, small && styles.playBtnMt]}>
            <PlayIcon size={13} />
          </View>
        </ScaleBtn>
      ) : null}
      {onEdit ? (
        <ScaleBtn
          scaleTo={0.9}
          onPress={() => onEdit(task)}
          label="タスクを編集"
        >
          <View style={[styles.editBtn, small && styles.editBtnMt]}>
            <PencilIcon size={15} />
          </View>
        </ScaleBtn>
      ) : null}
    </Pressable>
  );
}

/* ================= トースト（Sonner 相当） ================= */

export type FlashState = {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
} | null;

export function useFlash(): [
  FlashState,
  (text: string, action?: { label: string; onPress: () => void }) => void,
] {
  const [toast, setToast] = useState<FlashState>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = useCallback(
    (text: string, action?: { label: string; onPress: () => void }) => {
      if (timer.current) clearTimeout(timer.current);
      setToast({
        text,
        actionLabel: action?.label,
        onAction: action
          ? () => {
              setToast(null);
              action.onPress();
            }
          : undefined,
      });
      timer.current = setTimeout(() => setToast(null), 4200);
    },
    []
  );
  return [toast, flash];
}

/** Web の Sonner: 上中央、#181C24、radius 18、国境 rgba(255,255,255,.16)、影 0 14px 36px rgba(15,23,42,.28) */
export function Flash({ toast, topInset = 0 }: { toast: FlashState; topInset?: number }) {
  // Phase 9: 実機ではトーストがステータスバー（時計・電池）に被っていた。
  // 呼び出し側に頼らず Flash 自身がセーフエリア上端 + 余白を確保する。
  const insets = useSafeAreaInsets();
  // Phase 11（項目4）: トーストの入場も弱化（移動量 -16→-6、フェード主体に）
  // Phase 13（項目A）: スライドはサイドバーのピル基準（PILL_SPRING）に統一し、
  // フェードだけ timing で添える
  const ty = useSharedValue(-6);
  const op = useSharedValue(0);
  useEffect(() => {
    if (toast) {
      ty.value = withSpring(0, PILL_SPRING);
      op.value = withTiming(1, { duration: 160 });
    } else {
      ty.value = withSpring(-6, PILL_SPRING);
      op.value = withTiming(0, { duration: 140 });
    }
  }, [toast, ty, op]);
  const anim = useAnimatedStyle(() => ({
    transform: [{ translateY: ty.value }],
    opacity: op.value,
  }));
  if (!toast) return null;
  return (
    <Animated.View
      style={[styles.toastWrap, { top: 12 + insets.top + topInset }, anim]}
      pointerEvents="box-none"
    >
      <View style={styles.toast}>
        <Text style={styles.toastText}>{toast.text}</Text>
        {toast.actionLabel ? (
          <Pressable style={styles.toastAction} onPress={toast.onAction}>
            <Text style={styles.toastActionText}>{toast.actionLabel}</Text>
          </Pressable>
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cbox: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: 'rgba(20,24,32,0.3)',
    backgroundColor: 'rgba(255,255,255,0.6)',
    marginTop: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cboxSq: {
    width: 30,
    height: 30,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: 'rgba(20,24,32,0.3)',
    backgroundColor: 'rgba(255,255,255,0.6)',
    marginTop: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cboxSqSm: {
    width: 26,
    height: 26,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: 'rgba(20,24,32,0.3)',
    backgroundColor: 'rgba(255,255,255,0.6)',
    marginTop: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cboxOn: {
    backgroundColor: C.charcoal,
    borderColor: C.charcoal,
  },
  trow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 16,
    paddingHorizontal: 2,
    borderRadius: 8,
  },
  trowMt: {
    paddingVertical: 11,
    gap: 10,
  },
  tmain: { flex: 1, minWidth: 0 },
  ttitle: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '500',
    color: C.ink,
    lineHeight: 23,
  },
  ttitleMt: { fontSize: 14, lineHeight: 22 },
  ttitleDone: {
    color: C.faint,
    textDecorationLine: 'line-through',
    textDecorationColor: 'rgba(20,24,32,0.25)',
  },
  tmat: { color: C.slate, fontWeight: '600' },
  tsep: { color: 'rgba(90,100,117,0.5)', fontWeight: '400' },
  tmeta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
    rowGap: 4,
    marginTop: 3,
    alignItems: 'center',
  },
  tmetaMt: { marginTop: 2 },
  tmetaText: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
  },
  // .mt のメタは 12px
  tmetaTextMt: { fontSize: 12 },
  mOver: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.red,
    fontWeight: '500',
    backgroundColor: 'rgba(224,62,45,0.07)',
    paddingVertical: 1,
    paddingHorizontal: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  mAi: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.blue,
    fontWeight: '500',
  },
  playBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(59,91,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  playBtnMt: { width: 31, height: 31, borderRadius: 16 },
  editBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: C.hair,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  editBtnMt: { width: 31, height: 31, borderRadius: 16 },
  toastWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 200,
    paddingHorizontal: 16,
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#181C24',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    borderRadius: 18,
    paddingVertical: 13,
    paddingHorizontal: 16,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.28,
    shadowRadius: 36,
    elevation: 12,
    maxWidth: 560,
  },
  toastText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 13.5,
    fontWeight: '500',
    flexShrink: 1,
  },
  toastAction: {
    backgroundColor: '#fff',
    borderRadius: 999,
    paddingVertical: 5,
    paddingHorizontal: 12,
    flexShrink: 0,
  },
  toastActionText: {
    fontFamily: FONT,
    color: '#181C24',
    fontSize: 12.5,
    fontWeight: '600',
  },
});

// pillShadow は他部品（Seg 等）からも使う
export { pillShadow };
