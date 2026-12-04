import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  interpolateColor,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useFrameCallback,
  useSharedValue,
  withSpring,
  type SharedValue,
  withTiming,
} from 'react-native-reanimated';
import { WEEK, addDays, fmtDateJa, pad, parseYmd } from '../lib/date';
import { PANEL_SPRING, POPUP_SPRING } from '../lib/anim';
import { hapticSelection } from '../lib/haptics';
import { C, FONT, common, glassBlur, glassShadow, pillShadow } from '../lib/theme';
import { GlassFill } from './GlassFill';
import {
  CalendarFieldIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockFieldIcon,
  McalNextIcon,
  McalPrevIcon,
  PickerChevronIcon,
  XIcon,
} from './ui';

/**
 * モーダルを開いた直後、同じタップの touchend がモーダル内要素に抜けて
 * 誤選択されるのを防ぐガード（開いて 450ms 以内の操作を無視する）。
 */
function useTapThroughGuard() {
  const t = useRef(0);
  return {
    mark: () => {
      t.current = Date.now();
    },
    allow: () => Date.now() - t.current > 450,
  };
}

/**
 * ポップアップの出現/消滅アニメーション:
 * 背景 = opacity 0→1（150ms）、本体 = opacity + scale →1 + y →0 を POPUP_SPRING、
 * 退場 = opacity 0 / scale .99 / y 3（120ms）→ アンマウント。
 * Phase 9: 旧 SPRING(480/34) はオーバーシュートが強く実機で「強すぎる」と
 * 指摘されたため、移動量（scale .97〜 / y 6〜）とバネの両方を柔らかくした。
 * Phase 11（項目4）: 「まだ強い」と再指摘。スケール変化をほぼ消し
 * （.99〜）、移動量も 3px まで落としてフェード主体にした。
 */
function useMountAnim(visible: boolean, scaleFrom = 0.99, yFrom = 3) {
  const [mounted, setMounted] = useState(visible);
  const op = useSharedValue(0);
  const sc = useSharedValue(scaleFrom);
  const ty = useSharedValue(yFrom);
  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMounted(true);
      op.value = withTiming(1, { duration: 150 });
      sc.value = withSpring(1, POPUP_SPRING);
      ty.value = withSpring(0, POPUP_SPRING);
    } else {
      op.value = withTiming(0, { duration: 120 });
      sc.value = withTiming(0.99, { duration: 120 });
      ty.value = withTiming(3, {
        duration: 120,
      }, (fin) => {
        if (fin) runOnJS(setMounted)(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: op.value }));
  const popStyle = useAnimatedStyle(() => ({
    opacity: op.value,
    transform: [{ scale: sc.value }, { translateY: ty.value }],
  }));
  return { mounted, backdropStyle, popStyle };
}

/* ---------- ポップアップ土台（Web 版 .edit-pop 相当） ---------- */
export function Popup({
  visible,
  title,
  onClose,
  wide,
  closeVariant = 'bare',
  onConfirm,
  confirmDisabled,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  /** .ev-pop（400px）にする */
  wide?: boolean;
  /** icon = .icon-btn の丸ボタン（タスク/記録編集）、bare = 素の×（予定系） */
  closeVariant?: 'icon' | 'bare';
  /**
   * Phase 9（予定エディタ用）: 右上に ✓ ボタンを出し、押下で保存する。
   * 指定時は × がその左へずれる。未指定のポップアップは従来どおり。
   */
  onConfirm?: () => void;
  confirmDisabled?: boolean;
  children: React.ReactNode;
}) {
  const { height } = useWindowDimensions();
  const { mounted, backdropStyle, popStyle } = useMountAnim(visible);
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Animated.View style={[styles.backdropAbs, backdropStyle]} />
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.popCenter} pointerEvents="box-none">
          <Animated.View
            style={[styles.pop, wide && styles.popWide, popStyle]}
          >
            <GlassFill radius={26} intensity={60} />
            {onConfirm ? (
              <Pressable
                onPress={onConfirm}
                disabled={confirmDisabled}
                hitSlop={8}
                accessibilityLabel="保存する"
                style={[styles.confirmBtn, confirmDisabled && { opacity: 0.45 }]}
              >
                <CheckIcon color="#fff" size={17} strokeWidth={2.8} />
              </Pressable>
            ) : null}
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityLabel="閉じる"
              style={[
                closeVariant === 'icon' ? styles.closeIconBtn : styles.closeBare,
                onConfirm ? styles.closeShifted : null,
              ]}
            >
              {closeVariant === 'icon' ? (
                <XIcon size={15} strokeWidth={2.4} color={C.ink} />
              ) : (
                <XIcon size={16} strokeWidth={2.2} color={C.ink} />
              )}
            </Pressable>
            <Text style={[styles.popTitle, onConfirm && { paddingRight: 92 }]}>
              {title}
            </Text>
            <ScrollView
              style={{ maxHeight: height * 0.92 - 130 }}
              showsVerticalScrollIndicator={false}
            >
              {children}
            </ScrollView>
          </Animated.View>
        </View>
      </View>
    </Modal>
  );
}

/* ---------- ラベル付きフィールド（Web 版 .fld） ---------- */
export function Fld({
  label,
  small,
  children,
}: {
  label: string;
  /** .edit-label（11px faint）にする */
  small?: boolean;
  children: React.ReactNode;
}) {
  return (
    <View style={styles.fld}>
      <Text style={small ? styles.fldLabelSmall : styles.fldLabel}>{label}</Text>
      {children}
    </View>
  );
}

/* ---------- テキスト入力（Web 版 .field-wrap + focus 色） ---------- */
export function Input({
  focusStyle,
  style,
  ...props
}: React.ComponentProps<typeof TextInput> & { focusStyle?: boolean }) {
  const [focus, setFocus] = useState(false);
  return (
    <TextInput
      {...props}
      style={[
        common.field,
        focus && focusStyle !== false ? common.fieldFocus : null,
        style,
      ]}
      placeholderTextColor={C.faint}
      onFocus={(e) => {
        setFocus(true);
        props.onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocus(false);
        props.onBlur?.(e);
      }}
    />
  );
}

/* ---------- 単位付き入力（Web 版 .field-wrap + .field-unit） ---------- */
export function UnitInput({
  unit,
  style,
  ...props
}: React.ComponentProps<typeof TextInput> & { unit: string }) {
  const [focus, setFocus] = useState(false);
  return (
    <View style={[styles.unitWrap, focus && styles.unitWrapFocus]}>
      <TextInput
        {...props}
        style={[styles.unitInput, style]}
        placeholderTextColor={C.faint}
        onFocus={(e) => {
          setFocus(true);
          props.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocus(false);
          props.onBlur?.(e);
        }}
      />
      <Text style={styles.unitText}>{unit}</Text>
    </View>
  );
}

/* ---------- セグメント切替（Web 版 .scope-seg: 白ピルが layoutId でスライド） ---------- */
type SegLayout = { x: number; y: number; w: number; h: number };

export function Seg<T extends string>({
  value,
  options,
  onChange,
  disabled,
  variant,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  disabled?: boolean;
  /** stats = .stats-seg（内容幅・padding 10px 18px） */
  variant?: 'stats';
}) {
  const [layouts, setLayouts] = useState<Record<string, SegLayout>>({});
  const pillX = useSharedValue(0);
  const pillY = useSharedValue(0);
  const pillW = useSharedValue(0);
  const pillH = useSharedValue(0);
  const pillOp = useSharedValue(0);
  const readyRef = useRef(false);
  useEffect(() => {
    const l = layouts[value];
    if (!l) return;
    if (!readyRef.current) {
      readyRef.current = true;
      pillX.value = l.x;
      pillY.value = l.y;
      pillW.value = l.w;
      pillH.value = l.h;
      pillOp.value = 1;
    } else {
      pillX.value = withSpring(l.x, PANEL_SPRING);
      pillY.value = withSpring(l.y, PANEL_SPRING);
      pillW.value = withSpring(l.w, PANEL_SPRING);
      pillH.value = withSpring(l.h, PANEL_SPRING);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, layouts]);
  const pillStyle = useAnimatedStyle(() => ({
    left: pillX.value,
    top: pillY.value,
    width: pillW.value,
    height: pillH.value,
    opacity: pillOp.value,
  }));
  return (
    <View style={[styles.seg, disabled && { opacity: 0.45 }]}>
      <Animated.View style={[styles.segPill, pillStyle]} pointerEvents="none" />
      {options.map(([v, l]) => {
        const on = value === v;
        return (
          <Pressable
            key={v}
            disabled={disabled}
            onPress={() => onChange(v)}
            onLayout={(e) => {
              const { x, y, width, height } = e.nativeEvent.layout;
              setLayouts((prev) => {
                const p = prev[v];
                if (p && p.x === x && p.y === y && p.w === width && p.h === height)
                  return prev;
                return { ...prev, [v]: { x, y, w: width, h: height } };
              });
            }}
            style={[
              styles.segBtn,
              variant === 'stats' && styles.segBtnStats,
              variant !== 'stats' && { flex: 1 },
            ]}
          >
            <Text style={[styles.segText, on && styles.segTextOn]}>{l}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/* ---------- ガラスのプルダウン（Web 版 GlassSelect: 欄の直下にアンカー表示） ---------- */
type FieldRect = { x: number; y: number; w: number; h: number };

function SelRow({
  label,
  on,
  index,
  onPress,
}: {
  label: string;
  on: boolean;
  index: number;
  onPress: () => void;
}) {
  const op = useSharedValue(0);
  const ty = useSharedValue(3);
  useEffect(() => {
    const delay = 20 + index * 16;
    const t = setTimeout(() => {
      op.value = withSpring(1, PANEL_SPRING);
      ty.value = withSpring(0, PANEL_SPRING);
    }, delay);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const anim = useAnimatedStyle(() => ({
    opacity: op.value,
    transform: [{ translateY: ty.value }],
  }));
  return (
    <Animated.View style={anim}>
      <Pressable style={[styles.selOpt, on && styles.selOptOn]} onPress={onPress}>
        <Text style={[styles.selOptText, on && { fontWeight: '500' }]} numberOfLines={1}>
          {label}
        </Text>
        {on ? <CheckIcon color={C.blue} size={17} strokeWidth={2.4} /> : null}
      </Pressable>
    </Animated.View>
  );
}

export function PickerField({
  value,
  options,
  onChange,
  placeholder,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const { height: winH } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [panelMounted, setPanelMounted] = useState(false);
  const [rect, setRect] = useState<FieldRect | null>(null);
  const fieldRef = useRef<React.ElementRef<typeof View>>(null);
  const guard = useTapThroughGuard();
  const chev = useSharedValue(0);
  useEffect(() => {
    chev.value = withTiming(open ? 180 : 0, { duration: 160 });
  }, [open, chev]);
  const chevStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${chev.value}deg` }],
  }));
  // パネルの出現アニメーション（Phase 11 項目4でさらに弱化:
  // scale .99→1 / y ∓2→0 / PANEL_SPRING、背景 140ms、フェード主体）
  const pOp = useSharedValue(0);
  const pSc = useSharedValue(0.99);
  const pTy = useSharedValue(-2);
  const dropUp = rect ? winH - (rect.y + rect.h) <= 340 : false;
  const closePicker = () => {
    setOpen(false);
    // 退場（opacity 0 / scale .99 / y ∓2、120ms）のあとにアンマウント
    pOp.value = withTiming(0, { duration: 120 });
    pSc.value = withTiming(0.99, { duration: 120 });
    pTy.value = withTiming(dropUp ? 2 : -2, { duration: 120 }, (fin) => {
      if (fin) runOnJS(setPanelMounted)(false);
    });
  };
  useEffect(() => {
    if (open) {
      pOp.value = withTiming(1, { duration: 140 });
      pSc.value = withSpring(1, PANEL_SPRING);
      pTy.value = withSpring(0, PANEL_SPRING);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open ]);
  const panelStyle = useAnimatedStyle(() => ({
    opacity: pOp.value,
    transform: [{ scale: pSc.value }, { translateY: pTy.value }],
  }));
  const openMenu = () => {
    fieldRef.current?.measureInWindow((x, y, w, h) => {
      setRect({ x, y, w, h });
      pTy.value = winH - (y + h) <= 340 ? 2 : -2;
      guard.mark();
      setPanelMounted(true);
      setOpen(true);
    });
  };
  const maxPanelH = rect
    ? dropUp
      ? Math.min(320, rect.y - 16)
      : Math.min(320, winH - (rect.y + rect.h) - 16)
    : 320;
  return (
    <>
      <Pressable
        ref={fieldRef}
        style={[styles.selField, open && styles.selFieldOpen]}
        onPress={openMenu}
        accessibilityRole="button"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <Text
          style={[styles.selFieldText, !value && { color: C.faint }]}
          numberOfLines={1}
        >
          {value || placeholder || '未選択'}
        </Text>
        <Animated.View style={chevStyle}>
          <ChevronDownIcon />
        </Animated.View>
      </Pressable>
      <Modal
        visible={panelMounted && !!rect}
        transparent
        animationType="none"
        onRequestClose={closePicker}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (guard.allow()) closePicker();
            }}
          />
          {rect ? (
            <Animated.View
              style={[
                styles.selPanel,
                {
                  left: rect.x,
                  width: rect.w,
                  maxHeight: maxPanelH,
                  ...(dropUp
                    ? { bottom: winH - rect.y + 6 }
                    : { top: rect.y + rect.h + 6 }),
                  transformOrigin: dropUp ? 'bottom center' : 'top center',
                },
                panelStyle,
              ]}
            >
              <GlassFill radius={26} intensity={60} />
              <ScrollView showsVerticalScrollIndicator={false}>
                {options.map((o, i) => (
                  <SelRow
                    key={o}
                    label={o}
                    index={i}
                    on={o === value}
                    onPress={() => {
                      if (!guard.allow()) return;
                      onChange(o);
                      closePicker();
                    }}
                  />
                ))}
              </ScrollView>
            </Animated.View>
          ) : null}
        </View>
      </Modal>
    </>
  );
}

/* ---------- 日付/時刻ポップの土台（Web 版 .gcal-backdrop / .gcal-pop） ---------- */
function GcalPop({
  open,
  onClose,
  width,
  contextLabel,
  contextMaxWidth,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** ポップの幅を固定する（カレンダーは DayGrid 280 + padding 40 = 320） */
  width?: number;
  contextLabel?: string;
  /** コンテキストラベルの最大幅（長いタイトルでもポップが広がらないように） */
  contextMaxWidth?: number;
  children: React.ReactNode;
}) {
  const { mounted, backdropStyle, popStyle } = useMountAnim(open);
  // 開いた直後 450ms は中身の操作を無効化（開いたタップの抜け防止、旧ガードと同じ役割）
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setReady(false);
      const t = setTimeout(() => setReady(true), 450);
      return () => clearTimeout(t);
    }
  }, [open ]);
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.modalRoot}>
        <Animated.View style={[styles.gcalBackdropAbs, backdropStyle]} />
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => {
            if (ready) onClose();
          }}
        />
        <View style={styles.popCenter} pointerEvents="box-none">
          <Animated.View
            style={[styles.gcalPop, width ? { width } : null, popStyle]}
          >
            <GlassFill radius={26} intensity={60} />
            {contextLabel ? (
              <Text
                style={[
                  styles.gcalContext,
                  contextMaxWidth ? { maxWidth: contextMaxWidth } : null,
                ]}
                numberOfLines={1}
              >
                {contextLabel}
              </Text>
            ) : null}
            <View pointerEvents={ready ? 'auto' : 'none'}>{children}</View>
          </Animated.View>
        </View>
      </View>
    </Modal>
  );
}

/* ---------- 日付フィールド（Web 版 GlassDateField: .field-wrap + DayPicker ポップ） ---------- */
export function DateField({
  value,
  onChange,
  clearable,
  placeholder,
  contextLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  clearable?: boolean;
  placeholder?: string;
  contextLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable style={styles.dateField} onPress={() => setOpen(true)}>
        <Text
          style={[styles.dateFieldText, !value && { color: C.faint }]}
          numberOfLines={1}
        >
          {value ? fmtDateJa(value) : placeholder || '日付'}
        </Text>
        <CalendarFieldIcon />
      </Pressable>
      <GcalPop
        open={open}
        onClose={() => setOpen(false)}
        width={320}
        contextLabel={contextLabel}
        contextMaxWidth={280}
      >
        <DayGrid
          initialYm={value ? value.slice(0, 7) : undefined}
          selected={value}
          onPick={(d) => {
            onChange(d);
            setOpen(false);
          }}
        />
        {clearable && value ? (
          <Pressable
            style={styles.gcalClear}
            onPress={() => {
              onChange('');
              setOpen(false);
            }}
          >
            <Text style={styles.gcalClearText}>日付を消す</Text>
          </Pressable>
        ) : null}
      </GcalPop>
    </>
  );
}

/**
 * 複数日選択フィールド（Web 版 MultiDateField の移植、予定の追加専用）:
 * ボタンには「N日選択中」、ポップは context「日付」+ 複数選択グリッド + 完了。
 */
export function MultiDateField({
  dates,
  onChange,
}: {
  dates: string[];
  onChange: (ds: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const set = useMemo(() => new Set(dates), [dates]);
  const toggle = (d: string) => {
    onChange(
      dates.includes(d)
        ? dates.filter((x) => x !== d)
        : [...dates, d].sort()
    );
  };
  return (
    <>
      <Pressable style={styles.dateField} onPress={() => setOpen(true)}>
        <Text
          style={[styles.dateFieldText, !dates.length && { color: C.faint }]}
          numberOfLines={1}
        >
          {dates.length ? `${dates.length}日選択中` : '日付を選ぶ'}
        </Text>
        <CalendarFieldIcon />
      </Pressable>
      <GcalPop
        open={open}
        onClose={() => setOpen(false)}
        width={320}
        contextLabel="日付"
        contextMaxWidth={280}
      >
        <DayGrid
          initialYm={dates.length ? dates[0].slice(0, 7) : undefined}
          multiSet={set}
          onPick={toggle}
        />
        <View style={styles.gtimeBtns}>
          <View style={{ flex: 1 }} />
          <Pressable style={common.btnSmall} onPress={() => setOpen(false)}>
            <Text style={common.btnSmallText}>完了</Text>
          </Pressable>
        </View>
      </GcalPop>
    </>
  );
}

/**
 * DayPicker 相当の月グリッド（月曜始まり・6週固定）。
 * caption 17px/500、ナビ 38px 円、曜日 11px faint（土=青・日=赤）、
 * 日セル 40px 円・14px、今日 = 青リング+青字、選択 = 青塗り+白字。
 */
export function DayGrid({
  initialYm,
  selected,
  multiSet,
  onPick,
}: {
  initialYm?: string;
  selected?: string;
  /** 複数選択モード（Web の DayPicker mode="multiple"）: 含まれる日が選択表示 */
  multiSet?: ReadonlySet<string>;
  onPick: (ymd: string) => void;
}) {
  const todayStr = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, []);
  const [ym, setYm] = useState(
    () => initialYm || (selected ? selected.slice(0, 7) : todayStr.slice(0, 7))
  );
  const cells = useMemo(() => {
    const [y, mo] = ym.split('-').map(Number);
    const firstDow = new Date(y, mo - 1, 1).getDay();
    const lead = (firstDow + 6) % 7; // 月曜始まり
    const start = addDays(`${ym}-01`, -lead);
    return Array.from({ length: 42 }, (_, i) => {
      const ymd = addDays(start, i);
      const d = parseYmd(ymd);
      return { ymd, d: d.getDate(), out: ymd.slice(0, 7) !== ym, dow: d.getDay() };
    });
  }, [ym]);
  const [y, mo] = ym.split('-').map(Number);
  const shift = (n: number) => {
    const d = new Date(y, mo - 1 + n, 1);
    setYm(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  };
  return (
    <View>
      <View style={styles.dpHead}>
        <Text style={styles.dpCaption}>
          {y}年{mo}月
        </Text>
        <View style={styles.dpNav}>
          <Pressable style={styles.dpNavBtn} onPress={() => shift(-1)} accessibilityLabel="前の月">
            <PickerChevronIcon dir="prev" />
          </Pressable>
          <Pressable style={styles.dpNavBtn} onPress={() => shift(1)} accessibilityLabel="次の月">
            <PickerChevronIcon dir="next" />
          </Pressable>
        </View>
      </View>
      <View style={styles.dpWd}>
        {['月', '火', '水', '木', '金', '土', '日'].map((w, i) => (
          <Text
            key={w}
            style={[
              styles.dpWdText,
              i === 5 && { color: C.blue },
              i === 6 && { color: C.red },
            ]}
          >
            {w}
          </Text>
        ))}
      </View>
      <View style={styles.dpGrid}>
        {cells.map((c) => {
          const sel = multiSet ? multiSet.has(c.ymd) : selected === c.ymd;
          const isToday = todayStr === c.ymd;
          return (
            <Pressable key={c.ymd} style={styles.dpCell} onPress={() => onPick(c.ymd)}>
              <View
                style={[
                  styles.dpDay,
                  isToday && !sel && styles.dpDayToday,
                  sel && styles.dpDaySel,
                ]}
              >
                <Text
                  style={[
                    styles.dpDayText,
                    c.out && styles.dpDayOut,
                    !sel && !c.out && c.dow === 6 && { color: C.blue },
                    !sel && !c.out && c.dow === 0 && { color: C.red },
                    isToday && !sel && { color: C.blue, fontWeight: '500' },
                    sel && { color: '#fff', fontWeight: '500' },
                  ]}
                >
                  {c.d}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * 月カレンダー（Web 版 MonthTasks の .mcal が寸法の正）。
 * Phase 8 のユーザー決定で **月曜始まり**（Web の日曜始まりより優先）。
 * セルは % 幅 + flexWrap だと Yoga のピクセル丸めで 7 列目が落ちて
 * 金曜で折り返す（実機報告）ため、6 行 × 7 セルの明示行 + flex:1 で組む。
 * 選択 = charcoal 塗り、今日 = 青リング、ドット青。
 */
export function MonthGrid({
  ym,
  selected,
  dots,
  todayMark,
  onMoveMonth,
  onPick,
}: {
  ym: string;
  selected?: string;
  dots?: Set<string>;
  todayMark?: string;
  onMoveMonth: (ym: string) => void;
  onPick: (ymd: string) => void;
}) {
  const cells = useMemo(() => buildCells(ym), [ym]);
  const [y, mo] = ym.split('-').map(Number);
  const shift = (n: number) => {
    const d = new Date(y, mo - 1 + n, 1);
    onMoveMonth(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  };
  return (
    <View>
      <View style={styles.mcalHead}>
        <Pressable style={styles.mcalNav} onPress={() => shift(-1)} hitSlop={8} accessibilityLabel="前の月">
          <McalPrevIcon />
        </Pressable>
        <Text style={styles.mcalTitle}>
          {y}年{mo}月
        </Text>
        <Pressable style={styles.mcalNav} onPress={() => shift(1)} hitSlop={8} accessibilityLabel="次の月">
          <McalNextIcon />
        </Pressable>
      </View>
      <View style={styles.mcalWd}>
        {['月', '火', '水', '木', '金', '土', '日'].map((w, i) => (
          <Text
            key={w}
            style={[
              styles.mcalWdText,
              i === 5 && { color: C.blue },
              i === 6 && { color: C.red },
            ]}
          >
            {w}
          </Text>
        ))}
      </View>
      <View>
        {Array.from({ length: 6 }, (_, r) => (
          <View key={r} style={styles.mcalRow}>
            {cells.slice(r * 7, r * 7 + 7).map((c) => {
              const sel = selected === c.ymd;
              const isToday = todayMark === c.ymd;
              return (
                <Pressable
                  key={c.ymd}
                  style={[styles.mcalCell, c.out && { opacity: 0.32 }]}
                  onPress={() => onPick(c.ymd)}
                >
                  <View
                    style={[
                      styles.mcalNum,
                      isToday && styles.mcalNumToday,
                      sel && styles.mcalNumSel,
                    ]}
                  >
                    <Text
                      style={[
                        styles.mcalDayText,
                        c.dow === 0 && { color: C.red },
                        c.dow === 6 && { color: C.blue },
                        sel && { color: '#fff' },
                      ]}
                    >
                      {c.d}
                    </Text>
                    <View
                      style={[
                        styles.mcalDot,
                        dots?.has(c.ymd)
                          ? { backgroundColor: sel ? '#fff' : C.blue, opacity: sel ? 0.95 : 0.8 }
                          : { backgroundColor: 'transparent' },
                      ]}
                    />
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

/** 月曜始まり6週分のセル（Phase 8: ユーザー決定で月曜始まりに統一） */
export function buildCells(ym: string) {
  const [y, mo] = ym.split('-').map(Number);
  const firstDow = new Date(y, mo - 1, 1).getDay(); // 0=日
  const lead = (firstDow + 6) % 7; // 月曜始まりの前月埋め
  const start = addDays(`${ym}-01`, -lead);
  return Array.from({ length: 42 }, (_, i) => {
    const ymd = addDays(start, i);
    const d = parseYmd(ymd);
    return { ymd, d: d.getDate(), out: ymd.slice(0, 7) !== ym, dow: d.getDay() };
  });
}

/* ---------- 時刻フィールド（Web 版 GlassTimeField: ホイールピッカー） ---------- */
const WHEEL_ITEM = 36;
const WHEEL_H = 180;

const WheelItem = React.memo(function WheelItem({
  index,
  off,
}: {
  index: number;
  off: SharedValue<number>;
}) {
  const wrapStyle = useAnimatedStyle(() => {
    const d = index - off.value / WHEEL_ITEM;
    const a = Math.min(Math.abs(d), 3);
    return {
      opacity: 1 - a * 0.3,
      transform: [
        {
          translateY:
            (WHEEL_H - WHEEL_ITEM) / 2 + index * WHEEL_ITEM - off.value,
        },
        { perspective: 300 },
        { rotateX: `${(-d * 14).toFixed(2)}deg` },
        { scale: 1 - a * 0.1 },
      ],
    };
  });
  const textStyle = useAnimatedStyle(() => {
    const d = index - off.value / WHEEL_ITEM;
    const center = Math.abs(d) < 0.5;
    return {
      color: center ? C.ink : C.slate,
      fontWeight: center ? ('800' as const) : ('500' as const),
    };
  });
  return (
    <Animated.View style={[styles.wheelItem, wrapStyle]}>
      <Animated.Text style={[styles.wheelItemText, textStyle]}>
        {pad(index)}
      </Animated.Text>
    </Animated.View>
  );
});

/* eslint-disable react-hooks/immutability -- Reanimated の SharedValue への代入はホイールの正規のパターン（TimetableScreen と同じ） */
/**
 * 時刻ホイール（Phase 7 で全面書き換え）。
 * 以前の ScrollView 実装は RN Web で snapToInterval が効かず中途半端な位置で
 * 止まり、中央バンドが文字の上に被って選択行が薄く見えた。ここでは:
 * - 選択行の強調は Web 版と同一式: opacity 1 - min(|d|,3)*.30 /
 *   rotateX(-d*14deg) / scale 1 - min(|d|,3)*.10、中央行（|d|<.5）は
 *   ink + 800、それ以外は slate + 500。バンドは文字の背面に置く。
 * - ドラッグ中は指に 1:1 追従（範囲外はラバーバンド 0.35）。
 * - 離した後はフリック速度を引き継ぐ慣性スクロール: 毎フレーム
 *   v *= exp(-0.002*dt_ms) で減衰（iOS の通常ピッカー相当 = ×0.998/ms）。
 *   移動量は初速に比例する（距離 ≒ v0 / 2 px）。速度が 35px/s を下回ったら
 *   最寄りの行へスプリングでスナップし、選択値は「中央に来た行」から決まる。
 * - 行タップでその行が中央へスクロールして選択される。
 */
function WheelColumn({
  count,
  value,
  onChange,
}: {
  count: number;
  value: number;
  onChange: (v: number) => void;
}) {
  const maxOff = (count - 1) * WHEEL_ITEM;
  const off = useSharedValue(value * WHEEL_ITEM);
  const vel = useSharedValue(0);
  const mode = useSharedValue<'idle' | 'drag' | 'decay'>('idle');
  const dragStartOff = useSharedValue(0);
  const panActive = useSharedValue(false);
  const lastIdx = useSharedValue(value);

  const snapToIdx = React.useCallback(
    (idx: number) => {
      'worklet';
      const c = Math.max(0, Math.min(count - 1, idx));
      off.value = withSpring(c * WHEEL_ITEM, {
        stiffness: 320,
        damping: 30,
        mass: 0.7,
      });
    },
    [count, off]
  );

  // Phase 10: 中央の行が変わるたびに軽い選択ハプティクス（ネイティブのみ）
  const notifyChange = React.useCallback(
    (idx: number) => {
      hapticSelection();
      onChange(idx);
    },
    [onChange]
  );

  // 選択値は常に「中央に来た行」から決まる（ドラッグ/減衰/スナップ共通）
  useAnimatedReaction(
    () => Math.max(0, Math.min(count - 1, Math.round(off.value / WHEEL_ITEM))),
    (idx, prev) => {
      if (idx !== prev && idx !== lastIdx.value) {
        lastIdx.value = idx;
        runOnJS(notifyChange)(idx);
      }
    }
  );

  // 慣性減衰の駆動（モードが decay のときだけ進める）
  useFrameCallback((info) => {
    if (mode.value !== 'decay') return;
    const dt = Math.min(Math.max(info.timeSincePreviousFrame ?? 16, 0), 50);
    const v0 = vel.value;
    let next = off.value + (v0 * dt) / 1000;
    vel.value = v0 * Math.exp(-0.002 * dt);
    if (next <= 0) {
      next = 0;
      vel.value = 0;
    } else if (next >= maxOff) {
      next = maxOff;
      vel.value = 0;
    }
    off.value = next;
    if (Math.abs(vel.value) < 35) {
      mode.value = 'idle';
      snapToIdx(Math.round(next / WHEEL_ITEM));
    }
  });

  const pan = Gesture.Pan()
    .onBegin(() => {
      cancelAnimation(off);
      mode.value = 'drag';
      vel.value = 0;
      panActive.value = false;
      dragStartOff.value = off.value;
    })
    .onStart(() => {
      panActive.value = true;
    })
    .onUpdate((e) => {
      const raw = dragStartOff.value - e.translationY;
      if (raw < 0) off.value = raw * 0.35;
      else if (raw > maxOff) off.value = maxOff + (raw - maxOff) * 0.35;
      else off.value = raw;
    })
    .onEnd((e) => {
      const v = -e.velocityY;
      if (Math.abs(v) < 60) {
        mode.value = 'idle';
        snapToIdx(Math.round(off.value / WHEEL_ITEM));
      } else {
        vel.value = v;
        mode.value = 'decay';
      }
    })
    .onFinalize(() => {
      // タップ（Pan 未活性化）では Tap 側の選択を邪魔しない
      if (mode.value === 'drag' && panActive.value) {
        snapToIdx(Math.round(off.value / WHEEL_ITEM));
      }
      if (mode.value === 'drag') mode.value = 'idle';
      panActive.value = false;
    });

  const tap = Gesture.Tap()
    .maxDuration(300)
    .maxDistance(14)
    .onEnd((e) => {
      cancelAnimation(off);
      mode.value = 'idle';
      const idx = Math.floor(
        (e.y + off.value - (WHEEL_H - WHEEL_ITEM) / 2) / WHEEL_ITEM
      );
      snapToIdx(idx);
    });

  return (
    <GestureDetector gesture={Gesture.Race(tap, pan)}>
      <View style={styles.wheelWrap}>
        <View style={styles.wheelBand} pointerEvents="none" />
        <View style={styles.wheelItems} pointerEvents="none">
          {Array.from({ length: count }, (_, i) => (
            <WheelItem key={i} index={i} off={off} />
          ))}
        </View>
      </View>
    </GestureDetector>
  );
}
/* eslint-enable react-hooks/immutability */

export function TimeField({
  value,
  onChange,
  contextLabel,
}: {
  value: string; // "HH:MM"
  onChange: (v: string) => void;
  contextLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [h, setH] = useState(20);
  const [m, setM] = useState(0);
  const openPicker = () => {
    const p = (value || '20:00').split(':').map((x) => parseInt(x, 10) || 0);
    setH(p[0] || 0);
    setM(p[1] || 0);
    setOpen(true);
  };
  return (
    <>
      <Pressable style={styles.timeField} onPress={openPicker}>
        <Text style={[styles.dateFieldText, !value && { color: C.faint }]}>
          {value || '時刻'}
        </Text>
        <ClockFieldIcon />
      </Pressable>
      <GcalPop
        open={open}
        onClose={() => setOpen(false)}
        contextLabel={contextLabel}
        contextMaxWidth={156}
      >
        <View style={styles.timeWheels}>
          <WheelColumn count={24} value={h} onChange={setH} />
          <Text style={styles.wheelColon}>:</Text>
          <WheelColumn count={60} value={m} onChange={setM} />
        </View>
        <View style={styles.gtimeBtns}>
          <Pressable onPress={() => setOpen(false)} hitSlop={8}>
            <Text style={styles.gcalCancel}>キャンセル</Text>
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable
            style={common.btnBlueSmall}
            onPress={() => {
              onChange(`${pad(h)}:${pad(m)}`);
              setOpen(false);
            }}
          >
            <Text style={common.btnSmallText}>決定</Text>
          </Pressable>
        </View>
      </GcalPop>
    </>
  );
}

/* ---------- スイッチ行（Web 版 .switch: 52×30、ノブは PANEL_SPRING でスライド） ---------- */
/** スイッチ本体（Web 版 .switch）。ラベルなしで単体でも使える */
export function Switch({
  value,
  onChange,
  disabled,
  accessibilityLabel,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const prog = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    prog.value = withSpring(value ? 1 : 0, PANEL_SPRING);
  }, [value, prog]);
  const trackStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      prog.value,
      [0, 1],
      ['rgba(100,116,139,0.30)', '#3B5BFF']
    ),
  }));
  const knobStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: prog.value * 22 }],
  }));
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onChange(!value)}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      style={disabled && { opacity: 0.45 }}
    >
      <Animated.View style={[styles.switch, trackStyle]}>
        <Animated.View style={[styles.knob, knobStyle]} />
      </Animated.View>
    </Pressable>
  );
}

export function SwitchRow({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={styles.switchRow}>
      <Text style={styles.switchLabel}>{label}</Text>
      <Switch value={value} onChange={onChange} disabled={disabled} accessibilityLabel={label} />
    </View>
  );
}

export { WEEK };

const styles = StyleSheet.create({
  // ---- モーダル共通 ----
  modalRoot: { flex: 1 },
  popCenter: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  // ---- Popup（.edit-backdrop / .edit-pop） ----
  backdropAbs: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(15,23,42,0.34)',
  },
  pop: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: C.glassHi,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 26,
    padding: 24,
    ...glassShadow,
    ...glassBlur,
  },
  popWide: { maxWidth: 400 },
  popTitle: {
    fontFamily: FONT,
    fontSize: 16,
    fontWeight: '500',
    color: C.ink,
    lineHeight: 23,
    paddingRight: 40,
    // Web では .edit-title の margin-bottom:16 と .fld の margin-top:18 が相殺されて 18。
    // RN は相殺されないため、間隔は後続の Fld 側（marginTop:18）に寄せる。
    marginBottom: 0,
  },
  closeIconBtn: {
    position: 'absolute',
    top: 12,
    right: 12,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  closeBare: {
    position: 'absolute',
    top: 12,
    right: 12,
    padding: 6,
    zIndex: 2,
  },
  // ✓ 保存ボタン（予定エディタ用）: 右上の青い丸。× は左へずらす
  confirmBtn: {
    position: 'absolute',
    top: 10,
    right: 12,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: C.blue,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 3,
  },
  closeShifted: { right: 54 },
  // ---- Fld（.fld） ----
  fld: { marginTop: 18 },
  fldLabel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.52,
    marginBottom: 8,
  },
  fldLabelSmall: {
    fontFamily: FONT,
    fontSize: 11,
    fontWeight: '500',
    color: C.faint,
    letterSpacing: 0.66,
    marginBottom: 7,
  },
  // ---- UnitInput（.field-wrap） ----
  unitWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: C.fieldBg,
    borderColor: C.fieldBorder,
    borderWidth: 1,
    borderRadius: 20,
    minHeight: 52,
    paddingHorizontal: 14,
  },
  unitWrapFocus: {
    borderColor: 'rgba(59,91,255,0.55)',
    backgroundColor: 'rgba(255,255,255,0.78)',
  },
  unitInput: {
    fontFamily: FONT,
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    color: C.ink,
    paddingVertical: 9,
  },
  unitText: {
    fontFamily: FONT,
    color: C.faint,
    fontSize: 13,
    fontWeight: '500',
    paddingLeft: 6,
  },
  // ---- Seg（.scope-seg） ----
  seg: {
    flexDirection: 'row',
    backgroundColor: 'rgba(20,24,32,0.06)',
    borderRadius: 999,
    padding: 4,
    gap: 4,
  },
  segBtn: {
    position: 'relative',
    minHeight: 38,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    zIndex: 1,
  },
  segBtnStats: { paddingVertical: 10, paddingHorizontal: 18 },
  segPill: {
    position: 'absolute',
    backgroundColor: '#fff',
    borderRadius: 999,
    ...pillShadow,
  },
  segText: {
    fontFamily: FONT,
    fontSize: 14,
    fontWeight: '600',
    color: C.slate,
  },
  segTextOn: { color: C.ink, fontWeight: '500' },
  // ---- PickerField（.selfield / .sel-panel: 欄の直下にアンカー） ----
  selField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 52,
    paddingVertical: 9,
    paddingHorizontal: 18,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 999,
    backgroundColor: C.fieldBg,
  },
  selFieldOpen: { borderColor: 'rgba(59,91,255,0.55)' },
  selFieldText: {
    fontFamily: FONT,
    flex: 1,
    fontSize: 16,
    color: C.ink,
  },
  selPanel: {
    position: 'absolute',
    backgroundColor: C.glassHi,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 26,
    padding: 8,
    ...glassShadow,
    ...glassBlur,
  },
  selOpt: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 999,
  },
  selOptOn: {
    backgroundColor: '#fff',
    ...pillShadow,
  },
  selOptText: {
    fontFamily: FONT,
    flex: 1,
    fontSize: 15,
    color: C.ink,
  },
  // ---- DateField / DayGrid（.field-wrap.date-field / .gcal-pop） ----
  dateField: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.fieldBg,
    borderColor: C.fieldBorder,
    borderWidth: 1,
    borderRadius: 20,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  dateFieldText: {
    fontFamily: FONT,
    flex: 1,
    // Web の .date-field は font:inherit = body の 15px（入力欄の 16px とは別）
    fontSize: 15,
    color: C.ink,
  },
  gcalBackdropAbs: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(15,23,42,0.34)',
  },
  gcalPop: {
    backgroundColor: C.glassHi,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 26,
    padding: 20,
    ...glassShadow,
    ...glassBlur,
  },
  gcalContext: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '500',
    color: C.slate,
    marginBottom: 10,
  },
  gcalClear: { alignItems: 'center', paddingVertical: 10, marginTop: 12 },
  gcalClearText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.slate,
  },
  dpHead: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 38,
    paddingLeft: 4,
  },
  dpCaption: {
    fontFamily: FONT,
    flex: 1,
    fontSize: 17,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.34,
  },
  dpNav: { flexDirection: 'row', gap: 6 },
  dpNavBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dpWd: { flexDirection: 'row', marginTop: 6 },
  dpWdText: {
    fontFamily: FONT,
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '500',
    color: C.faint,
    paddingTop: 6,
    paddingBottom: 4,
  },
  dpGrid: { flexDirection: 'row', flexWrap: 'wrap', width: 280 },
  dpCell: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  dpDay: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dpDayToday: { borderWidth: 1.5, borderColor: 'rgba(59,91,255,0.6)' },
  dpDaySel: {
    backgroundColor: C.blue,
    shadowColor: '#3B5BFF',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.3,
    shadowRadius: 14,
    elevation: 4,
  },
  dpDayText: { fontFamily: FONT, fontSize: 14, color: C.ink },
  dpDayOut: { color: C.faint, opacity: 0.55 },
  // ---- MonthGrid（.mcal） ----
  mcalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    paddingBottom: 6,
  },
  mcalNav: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: C.glassBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mcalTitle: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.6,
  },
  mcalWd: { flexDirection: 'row', marginBottom: 4 },
  mcalWdText: {
    fontFamily: FONT,
    flex: 1,
    textAlign: 'center',
    fontSize: 11.5,
    color: C.slate,
  },
  mcalRow: { flexDirection: 'row' },
  mcalCell: {
    flex: 1,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 14,
  },
  mcalNum: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mcalNumToday: { borderWidth: 1.6, borderColor: C.blue },
  mcalNumSel: { backgroundColor: C.charcoal },
  mcalDayText: {
    fontFamily: FONT,
    fontSize: 13.5,
    lineHeight: 16,
    color: C.ink,
  },
  mcalDot: { width: 4, height: 4, borderRadius: 2, marginTop: 1 },
  // ---- TimeField（.time-field / ホイール） ----
  timeField: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 118,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.fieldBg,
    borderColor: C.fieldBorder,
    borderWidth: 1,
    borderRadius: 20,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  timeWheels: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  wheelWrap: {
    position: 'relative',
    width: 64,
    height: WHEEL_H,
    overflow: 'hidden',
  },
  // 選択バンドはホイールの文字より背面（以前は前面に被り中央行が薄く見えた）
  wheelBand: {
    position: 'absolute',
    left: 2,
    right: 2,
    top: (WHEEL_H - 38) / 2,
    height: 38,
    borderRadius: 13,
    backgroundColor: 'rgba(255,255,255,0.82)',
    borderWidth: 1,
    borderColor: C.glassBorder,
    shadowColor: '#64748B',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    zIndex: 0,
  },
  wheelItems: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    zIndex: 1,
  },
  wheelItem: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    height: WHEEL_ITEM,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wheelItemText: {
    fontFamily: FONT,
    fontSize: 16,
    fontVariant: ['tabular-nums'],
  },
  wheelColon: {
    fontFamily: FONT,
    fontSize: 16,
    fontWeight: '500',
    color: C.slate,
  },
  gtimeBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 14,
  },
  gcalCancel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.slate,
    padding: 8,
  },
  // ---- SwitchRow（.fld-row / .switch） ----
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
  },
  switchLabel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.52,
  },
  switch: {
    width: 52,
    height: 30,
    borderRadius: 999,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    padding: 3,
  },
  knob: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#fff',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 2,
  },
});
