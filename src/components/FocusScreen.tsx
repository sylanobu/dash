import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DashData, DashTask } from '../lib/api';
import { SHEET_SPRING } from '../lib/anim';
import { fmtDateJa, fmtTime, isoJstFromEpochMs } from '../lib/date';
import { C, FONT, common } from '../lib/theme';
import { Input, PickerField } from './fields';
import { SubjectChips } from './SubjectChips';
import { LiveDot, SessionElapsed, overdueMetaParts, taskMetaParts } from './HomeScreen';
import { ScaleBtn, TaskRow, XIcon } from './ui';
import type { TimerSession } from '../lib/timerSessionPlan';

/**
 * フォーカス画面（Web 版 FocusScreen の移植）:
 * fixed 全画面、計測中は「いまやってること＋タスク名 30px＋経過＋終了ボタン」、
 * 未計測時は TimerCard（カード地なし）、下部に今日の進捗と「今日のタスク一覧」。
 * 一覧はボタン中心からモーフするシート（SHEET_SPRING）で開く。
 */
export default function FocusScreen({
  visible,
  data,
  session,
  onExit,
  onToggle,
  onStart,
  onStartTask,
  onPause,
  onResume,
  onStop,
  onEditTask,
}: {
  visible: boolean;
  data: DashData;
  session: TimerSession | null;
  onExit: () => void;
  onToggle: (t: DashTask) => void;
  onStart: (
    name: string,
    materialId?: string | null,
    material?: string,
    subject?: string,
    taskId?: string
  ) => void;
  onStartTask: (t: DashTask) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onEditTask: (t: DashTask) => void;
}) {
  const { width: winW } = useWindowDimensions();
  const wide = winW >= 820;
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const [sel, setSel] = useState('');
  const [freeName, setFreeName] = useState('');
  // Phase 33: フリー開始で選ぶ科目（ホームのタイマーカードと同じ）
  const [freeSubject, setFreeSubject] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [btnCenter, setBtnCenter] = useState<{ x: number; y: number } | null>(null);
  const op = useSharedValue(0);
  const innerOp = useSharedValue(0);
  const btnRef = useRef<React.ElementRef<typeof View>>(null);

  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMounted(true);
      op.value = withTiming(1, { duration: 220 });
      innerOp.value = withTiming(1, { duration: 300 });
    } else {
      op.value = withTiming(0, { duration: 200 }, (fin) => {
        if (fin) runOnJS(setMounted)(false);
      });
      innerOp.value = withTiming(0, { duration: 150 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const screenStyle = useAnimatedStyle(() => ({ opacity: op.value }));
  const innerStyle = useAnimatedStyle(() => ({ opacity: innerOp.value }));

  const { overdue, todays } = useMemo(() => {
    const ov = data.todayTasks.filter(
      (t) => !t.done && t.date && t.date.slice(0, 10) < data.today
    );
    const td = data.todayTasks.filter((t) => !t.date || t.date.slice(0, 10) >= data.today);
    return { overdue: ov, todays: td };
  }, [data]);
  const doneN = todays.filter((t) => t.done).length;

  const taskOptions = useMemo(() => {
    const matOf: Record<string, string> = {};
    for (const t of data.todayTasks) {
      if (!(t.title in matOf)) matOf[t.title] = t.material || t.parent || '';
    }
    return data.taskOptions.map((title) => {
      const m = matOf[title];
      return { v: title, label: m && !title.startsWith(m) ? `${m} | ${title}` : title };
    });
  }, [data]);
  const selLabel = taskOptions.find((o) => o.v === sel)?.label || '';

  if (!mounted) return null;
  const elapsedSize = wide ? 108 : Math.min(winW * 0.26, 150);

  return (
    <Modal visible transparent animationType="none" onRequestClose={onExit}>
      <Animated.View style={[styles.root, screenStyle]}>
        <LinearGradient
          colors={['#F5F7FA', '#EDF1F5']}
          style={StyleSheet.absoluteFill}
        />
        <Pressable
          style={[styles.exitBtn, { top: 16 + insets.top }]}
          onPress={onExit}
          hitSlop={8}
          accessibilityLabel="通常表示に戻す"
        >
          <XIcon size={18} strokeWidth={2} color={C.ink} />
        </Pressable>
        <Animated.View
          style={[
            styles.inner,
            { maxWidth: wide ? 640 : 760 },
            innerStyle,
          ]}
        >
          <Text style={styles.focusDate}>{fmtDateJa(data.today)}</Text>
          {session ? (
            <View style={styles.liveBox}>
              <View style={styles.labelRow}>
                {session.state === 'running' ? <LiveDot size={8} /> : null}
                <Text style={styles.focusLabel}>
                  {session.state === 'running'
                    ? 'いまやってること'
                    : '一時停止中'}
                </Text>
              </View>
              <Text style={[styles.focusTask, wide && { fontSize: 26 }]}>
                {session.material && !session.name.startsWith(session.material)
                  ? `${session.material} | ${session.name}`
                  : session.name}
              </Text>
              <SessionElapsed session={session} fontSize={elapsedSize} />
              <Text style={styles.startAt}>
                {session.state === 'running'
                  ? `${fmtTime(isoJstFromEpochMs(session.segmentStartedAtMs))} 開始`
                  : '再開できます'}
              </Text>
              <View style={styles.focusBtnRow}>
                {session.state === 'running' ? (
                  <ScaleBtn onPress={onPause} style={{ flex: 1 }}>
                    <View style={styles.pauseBtn}>
                      <Text style={styles.pauseBtnText}>一時停止</Text>
                    </View>
                  </ScaleBtn>
                ) : (
                  <ScaleBtn onPress={onResume} style={{ flex: 1 }}>
                    <View style={styles.resumeBtn}>
                      <Text style={styles.resumeBtnText}>再開する</Text>
                    </View>
                  </ScaleBtn>
                )}
                <ScaleBtn onPress={onStop} style={{ flex: 1 }}>
                  <View style={styles.stopBtn}>
                    <Text style={styles.stopBtnText}>終了する</Text>
                  </View>
                </ScaleBtn>
              </View>
            </View>
          ) : (
            <View style={styles.idleBox}>
              <View style={styles.idleForm}>
                <PickerField
                  value={selLabel}
                  options={['未選択', ...taskOptions.map((o) => o.label)]}
                  onChange={(label) => {
                    const found = taskOptions.find((o) => o.label === label);
                    setSel(found ? found.v : '');
                  }}
                />
                <Input
                  style={{ marginTop: 12 }}
                  value={freeName}
                  onChangeText={setFreeName}
                  placeholder="内容を自由入力"
                />
                {!sel && (
                  <View style={{ marginTop: 12 }}>
                    <Text style={styles.subjLabel}>科目（任意）</Text>
                    <View style={{ marginTop: 6 }}>
                      <SubjectChips value={freeSubject} onChange={setFreeSubject} />
                    </View>
                  </View>
                )}
                <ScaleBtn
                  style={{ marginTop: 12 }}
                  onPress={() => {
                    const name = sel || freeName.trim();
                    if (!name) return;
                    const task = sel
                      ? data.todayTasks.find((t) => t.title === sel)
                      : null;
                    onStart(
                      name,
                      task?.materialId,
                      task?.material,
                      task ? undefined : freeSubject || undefined,
                      task?.id
                    );
                    setSel('');
                    setFreeName('');
                    setFreeSubject('');
                  }}
                >
                  <View style={styles.startBtn}>
                    <Text style={styles.startBtnText}>はじめる</Text>
                  </View>
                </ScaleBtn>
              </View>
            </View>
          )}
          <Text style={styles.progress}>
            今日のタスク {doneN} / {todays.length}件
          </Text>
          <View ref={btnRef} collapsable={false}>
            <ScaleBtn
              onPress={() => {
                btnRef.current?.measureInWindow((x, y, w, h) => {
                  setBtnCenter({ x: x + w / 2, y: y + h / 2 });
                  setSheetOpen(true);
                });
              }}
            >
              <View style={styles.tasksBtn}>
                <Text style={styles.tasksBtnText}>今日のタスク一覧</Text>
              </View>
            </ScaleBtn>
          </View>
        </Animated.View>

        <FocusSheet
          open={sheetOpen}
          btnCenter={btnCenter}
          overdue={overdue}
          todays={todays}
          today={data.today}
          doneN={doneN}
          total={todays.length}
          onClose={() => setSheetOpen(false)}
          onToggle={onToggle}
          onStartTask={onStartTask}
          onEditTask={onEditTask}
        />
      </Animated.View>
    </Modal>
  );
}

/* ---------- 今日のタスク一覧シート（ボタン中心からモーフ） ---------- */
function FocusSheet({
  open,
  btnCenter,
  overdue,
  todays,
  today,
  doneN,
  total,
  onClose,
  onToggle,
  onStartTask,
  onEditTask,
}: {
  open: boolean;
  btnCenter: { x: number; y: number } | null;
  overdue: DashTask[];
  todays: DashTask[];
  today: string;
  doneN: number;
  total: number;
  onClose: () => void;
  onToggle: (t: DashTask) => void;
  onStartTask: (t: DashTask) => void;
  onEditTask: (t: DashTask) => void;
}) {
  const { height: winH } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(open);
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const sc = useSharedValue(0.12);
  const op = useSharedValue(0);
  const rad = useSharedValue(120);
  const contentOp = useSharedValue(0);

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMounted(true);
      // origin は前回のものを保持（ボタン位置はほぼ不変）。初回は onLayout で入る
      if (origin) {
        op.value = withTiming(1, { duration: 160 });
        sc.value = withSpring(1, SHEET_SPRING);
        rad.value = withSpring(26, SHEET_SPRING);
        contentOp.value = withTiming(1, { duration: 220 });
      }
    } else {
      contentOp.value = withTiming(0, { duration: 120 });
      sc.value = withSpring(0.12, SHEET_SPRING);
      rad.value = withSpring(120, SHEET_SPRING);
      op.value = withTiming(0, { duration: 180 }, (fin) => {
        if (fin) runOnJS(setMounted)(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, origin]);
  const sheetStyle = useAnimatedStyle(() => ({
    opacity: op.value,
    borderRadius: rad.value,
    transform: [{ scale: sc.value }],
    transformOrigin: origin ? `${origin.x}px ${origin.y}px` : '50% 50%',
  }));
  const contentStyle = useAnimatedStyle(() => ({ opacity: contentOp.value }));
  const bdStyle = useAnimatedStyle(() => ({ opacity: op.value }));

  if (!mounted) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Animated.View style={[styles.sheetBackdrop, bdStyle]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      </Animated.View>
      <Animated.View
        style={[
          styles.sheet,
          { bottom: 10 + insets.bottom, maxHeight: winH * 0.78 },
          sheetStyle,
        ]}
        onLayout={(e) => {
          if (!origin && btnCenter) {
            const { x, y } = e.nativeEvent.layout;
            setOrigin({
              x: Math.round(btnCenter.x - x),
              y: Math.round(btnCenter.y - y),
            });
          }
        }}
      >
        <Animated.View style={contentStyle}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetHeadTitle}>今日のタスク</Text>
            <Text style={styles.sheetHeadTotal}>
              {doneN} / {total}件
            </Text>
            <Pressable
              style={styles.sheetClose}
              onPress={onClose}
              hitSlop={8}
              accessibilityLabel="閉じる"
            >
              <XIcon size={18} strokeWidth={2} color={C.ink} />
            </Pressable>
          </View>
          <ScrollView
            style={{ flexShrink: 1 }}
            showsVerticalScrollIndicator={false}
          >
            {overdue.length === 0 && todays.length === 0 ? (
              <Text style={common.empty}>今日のタスクはありません</Text>
            ) : (
              <>
                {overdue.length > 0 && (
                  <>
                    <Text style={styles.groupLabel}>
                      遅れているタスク（{overdue.length}件）
                    </Text>
                    {overdue.map((t) => (
                      <TaskRow
                        key={t.id}
                        task={t}
                        meta={overdueMetaParts(t, today)}
                        onToggle={onToggle}
                        onStart={onStartTask}
                        onEdit={onEditTask}
                      />
                    ))}
                    <Text style={styles.groupLabel}>今日のタスク</Text>
                  </>
                )}
                {todays.map((t) => (
                  <TaskRow
                    key={t.id}
                    task={t}
                    meta={taskMetaParts(t)}
                    onToggle={onToggle}
                    onStart={onStartTask}
                    onEdit={onEditTask}
                  />
                ))}
              </>
            )}
          </ScrollView>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
    paddingHorizontal: 20,
  },
  exitBtn: {
    position: 'absolute',
    right: 16,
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
  inner: {
    width: '94%',
    alignItems: 'center',
    gap: 18,
  },
  focusDate: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '500',
    color: C.slate,
    letterSpacing: 1.2,
  },
  liveBox: { alignItems: 'center', gap: 14, width: '100%' },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  focusLabel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.slate,
    letterSpacing: 1.56,
  },
  focusTask: {
    fontFamily: FONT,
    fontSize: 30,
    fontWeight: '500',
    color: C.ink,
    lineHeight: 44,
    textAlign: 'center',
  },
  startAt: {
    fontFamily: FONT,
    fontSize: 14,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  focusBtnRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 8,
    width: '100%',
    maxWidth: 440,
  },
  pauseBtn: {
    minHeight: 58,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.72)',
    borderWidth: 1,
    borderColor: 'rgba(20,24,32,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pauseBtnText: {
    fontFamily: FONT,
    color: C.ink,
    fontSize: 17,
    fontWeight: '500',
  },
  resumeBtn: {
    minHeight: 58,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.blue,
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resumeBtnText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 17,
    fontWeight: '500',
  },
  stopBtn: {
    minHeight: 58,
    paddingHorizontal: 34,
    borderRadius: 999,
    backgroundColor: C.charcoal,
    borderWidth: 1,
    borderColor: C.charcoal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtnText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 17,
    fontWeight: '500',
  },
  idleBox: { alignItems: 'center', width: '100%' },
  // Phase 33: フリー開始の科目チップ上の小ラベル
  subjLabel: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '500',
    color: C.slate,
    letterSpacing: 0.48,
    textAlign: 'left',
  },
  idleForm: { width: '92%', maxWidth: 520 },
  startBtn: {
    minHeight: 52,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.blue,
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  startBtnText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 16,
    fontWeight: '500',
  },
  progress: {
    fontFamily: FONT,
    fontSize: 13.5,
    color: C.slate,
  },
  tasksBtn: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderWidth: 1,
    borderColor: C.hair2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tasksBtnText: {
    fontFamily: FONT,
    color: C.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  sheetBackdrop: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    backgroundColor: 'rgba(15,23,42,0.32)',
  },
  sheet: {
    position: 'absolute',
    left: 10,
    right: 10,
    backgroundColor: 'rgba(255,255,255,0.97)',
    borderWidth: 1,
    borderColor: C.glassBorder,
    paddingTop: 18,
    paddingHorizontal: 20,
    paddingBottom: 16,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -18 },
    shadowOpacity: 0.2,
    shadowRadius: 44,
    elevation: 16,
    overflow: 'hidden',
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 4,
  },
  sheetHeadTitle: {
    fontFamily: FONT,
    fontSize: 16,
    fontWeight: '500',
    color: C.ink,
  },
  sheetHeadTotal: {
    fontFamily: FONT,
    marginLeft: 'auto',
    fontSize: 14,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  sheetClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupLabel: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '500',
    color: C.slate,
    letterSpacing: 0.48,
    paddingTop: 14,
    paddingBottom: 2,
    paddingHorizontal: 2,
  },
});
