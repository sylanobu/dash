import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {
  ApiError,
  DashData,
  DashRecord,
  DashTask,
  recordLabelParts,
} from '../lib/api';
import { fetchDataWithCache, loadDataCache } from '../lib/dataCache';
import { offlineNoticeText } from '../lib/dataCachePlan';
import { runMutation } from '../lib/offlineQueue';
import { errorReason } from '../lib/errors';
import { PILL_SPRING } from '../lib/anim';
import { useAuth } from '../lib/AuthContext';
import {
  daysBetween,
  fmtDateJa,
  fmtDateMd,
  fmtDurMin,
  fmtElapsed,
  fmtTime,
  nowIsoJst,
} from '../lib/date';
import { toIsoLocal } from '../lib/lifeBlocks';
import {
  getOpenRecord,
  setOpenRecordLocal,
  syncOpenRecord,
  useOpenRecord,
  useTimerSession,
} from '../lib/timerStore';
import {
  pauseTimer,
  resumeTimer,
  startTimer,
  stopTimer,
} from '../lib/timerOps';
import { TimerSession, timerElapsedMs } from '../lib/timerSessionPlan';
import { hapticLight, hapticSelection, hapticSuccess } from '../lib/haptics';
import { requestResync, useResyncHandler } from '../lib/resync';
import { noteDashData } from '../lib/widgetSync';
import { C, FONT, common } from '../lib/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTabBarClearance } from '../lib/useTabBarClearance';
import { GlassFill } from './GlassFill';
import {
  WebPullRefreshIndicator,
  useWebPullToRefresh,
} from './PullToRefresh';
import { RecordEditPopup, RecordSaveValues, TaskEditPopup } from './EditPopups';
import { Input, PickerField } from './fields';
import { SubjectChips } from './SubjectChips';
import FocusScreen from './FocusScreen';
import {
  Btn,
  Flash,
  FocusIcon,
  MetaPart,
  StreakClockIcon,
  TaskRow,
  useFlash,
} from './ui';

/** 計測中の経過表示（1秒ごとに進む）。fontSize はフォーカス画面用 */
export function Elapsed({
  startIso,
  fontSize,
}: {
  startIso: string;
  fontSize?: number;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const sec = (nowMs - Date.parse(startIso)) / 1000;
  return (
    <Text
      style={[
        styles.elapsed,
        fontSize ? { fontSize, lineHeight: Math.round(fontSize * 1.15) } : null,
      ]}
    >
      {fmtElapsed(sec)}
    </Text>
  );
}

/** Phase 46: セッション全体の経過表示（区間合計＋現在区間。一時停止中は凍結） */
export function SessionElapsed({
  session,
  fontSize,
}: {
  session: TimerSession;
  fontSize?: number;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (session.state !== 'running') return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [session.state, session.segmentStartedAtMs]);
  const sec = timerElapsedMs(session, nowMs) / 1000;
  return (
    <Text
      style={[
        styles.elapsed,
        fontSize ? { fontSize, lineHeight: Math.round(fontSize * 1.15) } : null,
      ]}
    >
      {fmtElapsed(sec)}
    </Text>
  );
}

/** LIVE ドット（Web の pulse: 1.6s で opacity .25 まで） */
export function LiveDot({ size = 8 }: { size?: number }) {
  const op = useSharedValue(1);
  useEffect(() => {
    const id = setInterval(() => {
      op.value = withTiming(op.value === 1 ? 0.25 : 1, { duration: 800 });
    }, 800);
    return () => clearInterval(id);
  }, [op]);
  const anim = useAnimatedStyle(() => ({ opacity: op.value }));
  return (
    <Animated.View
      style={[
        { width: size, height: size, borderRadius: size / 2, backgroundColor: C.red },
        anim,
      ]}
    />
  );
}

/** セグメント進捗（Web の .pbar: 高さ6・地 rgba(20,24,32,.10)・青フィル・右に %） */
function ProgressBar({ ratio }: { ratio: number }) {
  const w = useSharedValue(0);
  useEffect(() => {
    // Phase 13（項目A）: バネはサイドバーのピル基準（PILL_SPRING）に統一
    w.value = withSpring(ratio, PILL_SPRING);
  }, [ratio, w]);
  const anim = useAnimatedStyle(() => ({
    transform: [{ scaleX: w.value }],
  }));
  return (
    <View style={styles.pbarTrack}>
      <Animated.View style={[styles.pbarFill, anim]} />
    </View>
  );
}

export function taskMetaParts(t: DashTask): MetaPart[] {
  const parts: MetaPart[] = [];
  if (t.est) parts.push({ key: 'est', text: `目安 ${fmtDurMin(t.est)}` });
  if (t.subject) parts.push({ key: 'sub', text: t.subject });
  return parts;
}

export function overdueMetaParts(t: DashTask, today: string): MetaPart[] {
  const dd = daysBetween((t.date || '').slice(0, 10), today);
  const parts: MetaPart[] = [
    { key: 'over', text: `${dd}日超過`, kind: 'over' },
    { key: 'date', text: `${fmtDateMd(t.date)}の分` },
  ];
  return parts.concat(taskMetaParts(t));
}

export default function HomeScreen() {
  const { signOut } = useAuth();
  const bottomClearance = useTabBarClearance(28);
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<DashData | null>(null);
  const [err, setErr] = useState('');
  // Phase 47: キャッシュ表示中はその取得時刻を持ち、案内を出す
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const dataRef = useRef<DashData | null>(null);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);
  const [refreshing, setRefreshing] = useState(false);
  const [sel, setSel] = useState('');
  const [freeName, setFreeName] = useState('');
  // Phase 33: フリー開始で選ぶ科目（タスク開始では使わない）
  const [freeSubject, setFreeSubject] = useState('');
  const [toast, flash] = useFlash();
  const [editRecord, setEditRecord] = useState<DashRecord | null>(null);
  const [editTask, setEditTask] = useState<DashTask | null>(null);
  const [focusOpen, setFocusOpen] = useState(false);
  const { width: winW } = useWindowDimensions();
  // 計測中セッションは全画面共通の単一ストアから読む（Phase 7）
  const open = useOpenRecord();
  const session = useTimerSession();

  // Phase 45: ウィジェット／バッジ／Live Activity へ最新データを渡す
  useEffect(() => {
    if (data) noteDashData(data);
  }, [data]);

  const load = useCallback(async (): Promise<boolean> => {
    // Phase 47: 表示が無いときはまずキャッシュを出してから取り直す
    // （オフライン起動でも前回のタスクが見える。取得できれば差し替わる）
    let haveData = !!dataRef.current;
    if (!haveData) {
      const c = await loadDataCache();
      if (c) {
        setData(c.payload);
        setCachedAt(c.savedAt);
        haveData = true;
      }
    }
    try {
      const r = await fetchDataWithCache();
      if (r.fromCache) {
        // 表示中の楽観表示（未送信の操作）は古いキャッシュで巻き戻さない
        if (!haveData) setData(r.data);
        setCachedAt(r.cachedAt);
        setErr('');
        return false;
      }
      setData(r.data);
      syncOpenRecord(r.data.openRecord);
      setCachedAt(null);
      setErr('');
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
        return false;
      }
      if (!haveData) setErr('読み込みに失敗しました');
      return false;
    }
  }, [signOut]);

  // Phase 42: 引っ張り再同期と設定の「すべて再同期」の受け口
  useResyncHandler(
    'home',
    useCallback(
      async (payload) => {
        if (payload.data) {
          setData(payload.data);
          syncOpenRecord(payload.data.openRecord);
          setCachedAt(null);
          setErr('');
          return;
        }
        if (!(await load())) throw new Error('ホームの再同期に失敗しました');
      },
      [load]
    )
  );

  useEffect(() => {
    // 初回データ取得（以降は pull-to-refresh / 操作後の再取得）
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  // Phase 10（項目14）: 目標時間（タスクの目安）に到達したら触覚のみ。
  // （Phase 18 で終了サウンドはユーザー判断により廃止。音は鳴らさない）
  // 計測中レコード名と一致するタスクの est を目標にする。前面表示中のみ
  // （この画面がマウントされている間だけタイマーが生きる）。
  const sessionRecordId = session?.recordId;
  const sessionState = session?.state;
  const sessionName = session?.name;
  const sessionSegmentStart = session?.segmentStartedAtMs;
  const sessionAccumulated = session?.accumulatedMs;
  useEffect(() => {
    if (
      !sessionRecordId ||
      sessionState !== 'running' ||
      !sessionName ||
      sessionSegmentStart == null ||
      sessionAccumulated == null ||
      !data
    )
      return;
    const task =
      data.todayTasks.find((t) => t.title === sessionName) ||
      data.kadai.find((t) => t.title === sessionName);
    const est = task?.est;
    if (!est) return;
    const elapsed =
      sessionAccumulated + Math.max(0, Date.now() - sessionSegmentStart);
    const remainMs = est * 60000 - elapsed;
    if (remainMs <= 0) return;
    const id = setTimeout(() => {
      if (getOpenRecord()?.id !== sessionRecordId) return; // 既に停止済みなら何もしない
      hapticSuccess();
    }, remainMs);
    return () => clearTimeout(id);
  }, [
    sessionRecordId,
    sessionState,
    sessionName,
    sessionSegmentStart,
    sessionAccumulated,
    data,
  ]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await requestResync('home');
    } catch {
      flash('再同期に失敗しました');
    } finally {
      setRefreshing(false);
    }
  }, [flash]);
  const webPull = useWebPullToRefresh(onRefresh, refreshing);

  const toggle = useCallback(
    async (item: DashTask) => {
      const next = !item.done;
      setData((d) =>
        d
          ? {
              ...d,
              todayTasks: d.todayTasks.map((t) =>
                t.id === item.id ? { ...t, done: next } : t
              ),
              kadai: d.kadai.map((t) =>
                t.id === item.id ? { ...t, done: next } : t
              ),
            }
          : d
      );
      try {
        // Phase 44: オフラインキュー経由（未送信なら楽観表示を維持）
        const r = await runMutation(
          'toggle',
          { id: item.id, done: next },
          next ? 'タスク完了' : 'タスクを未完了に戻す'
        );
        if (r.status === 'queued') {
          flash('オフラインのため、接続が戻ったら送信します');
          return;
        }
        if (next) {
          flash('完了しました', {
            label: '元に戻す',
            onPress: async () => {
              await runMutation(
                'toggle',
                { id: item.id, done: false },
                'タスクを未完了に戻す'
              ).catch(() => {});
              load();
            },
          });
        }
      } catch (e) {
        flash('保存に失敗しました' + errorReason(e));
        load();
      }
    },
    [flash, load]
  );

  /**
   * タイマー操作（Phase 46: 開始・一時停止・再開・終了）。
   * 実処理は timerOps（セグメントモデル＋直列化＋失敗時ロールバック）。
   * 一時停止中は記録行が閉じ、再開で新しい行が始まる。
   */
  const insertClosed = useCallback((closed: DashRecord) => {
    setData((d) =>
      d
        ? {
            ...d,
            todayRecords: [
              closed,
              ...d.todayRecords.filter((r) => r.id !== closed.id),
            ],
          }
        : d
    );
  }, []);

  const start = useCallback(
    async (
      name: string,
      materialId?: string | null,
      material?: string,
      subject?: string,
      taskId?: string
    ) => {
      hapticSelection(); // Phase 10: 開始の触覚
      setFreeName('');
      setSel('');
      setFreeSubject('');
      const r = await startTimer({ name, materialId, material, subject, taskId });
      if (r.status === 'blocked' || r.status === 'failed') {
        flash(r.message || '開始に失敗しました');
        return;
      }
      if (r.status === 'queued') {
        flash('オフラインのため、接続が戻ったら送信します');
        return;
      }
      flash('タイマーを開始しました');
      load();
    },
    [flash, load]
  );

  const startTask = useCallback(
    (item: DashTask) => {
      void start(item.title, item.materialId, item.material, undefined, item.id);
    },
    [start]
  );

  const startFromTimer = useCallback(() => {
    const name = sel || freeName.trim();
    if (!name) return;
    const task = sel ? data?.todayTasks.find((t) => t.title === sel) : null;
    // Phase 33: 科目チップはフリー開始のときだけ付ける（タスク開始は教材から継承）
    void start(
      name,
      task?.materialId,
      task?.material,
      task ? undefined : freeSubject || undefined,
      task?.id
    );
  }, [data, freeName, freeSubject, sel, start]);

  const pause = useCallback(async () => {
    const r = await pauseTimer();
    if (r.status === 'blocked' || r.status === 'failed') {
      flash(r.message || '一時停止に失敗しました');
      return;
    }
    hapticLight();
    if (r.closed) insertClosed(r.closed);
    if (r.status === 'queued') {
      flash('オフラインのため、接続が戻ったら送信します');
      return;
    }
    flash('一時停止しました');
    load();
  }, [flash, insertClosed, load]);

  const resume = useCallback(async () => {
    hapticSelection();
    const r = await resumeTimer();
    if (r.status === 'blocked' || r.status === 'failed') {
      flash(r.message || '再開に失敗しました');
      return;
    }
    if (r.status === 'queued') {
      flash('オフラインのため、接続が戻ったら送信します');
      return;
    }
    flash('タイマーを再開しました');
    load();
  }, [flash, load]);

  const stop = useCallback(async () => {
    const r = await stopTimer();
    if (r.status === 'blocked' || r.status === 'failed') {
      flash(r.message || '終了に失敗しました');
      return;
    }
    hapticLight();
    if (r.closed) insertClosed(r.closed);
    if (r.status === 'queued') {
      flash('オフラインのため、接続が戻ったら送信します');
      return;
    }
    flash(r.closed ? '記録を保存しました' : 'タイマーを終了しました');
    load();
  }, [flash, insertClosed, load]);

  // 記録の削除（Web 版 requestDelete と同じ: 楽観削除→即確定→トーストで復元）
  const deleteRecord = useCallback(
    async (record: DashRecord) => {
      setEditRecord(null);
      if (getOpenRecord()?.id === record.id) setOpenRecordLocal(null);
      setData((d) =>
        d
          ? {
              ...d,
              todayRecords: d.todayRecords.filter((r) => r.id !== record.id),
              openRecord:
                d.openRecord && d.openRecord.id === record.id ? null : d.openRecord,
            }
          : d
      );
      try {
        await runMutation('recordDelete', { id: record.id }, '記録の削除');
      } catch {
        flash('削除に失敗しました');
        load();
        return;
      }
      flash('記録を削除しました', {
        label: '元に戻す',
        onPress: async () => {
          try {
            const tempId = `temp-${Date.now()}`;
            await runMutation(
              'recordStart',
              {
                name: record.name || '',
                materialId: null,
                subject: record.subject || '',
                tempId,
                startedAt: record.start || nowIsoJst(),
                material: '',
              },
              '記録の復元'
            );
            await runMutation(
              'recordUpdate',
              {
                id: tempId,
                name: record.name || '',
                start: record.start ? record.start.slice(0, 16) : '',
                end: record.end ? record.end.slice(0, 16) : '',
                memo: record.memo || '',
                subject: record.subject || undefined,
              },
              '記録の復元'
            );
          } catch {
            flash('復元に失敗しました');
          }
          load();
        },
      });
    },
    [flash, load]
  );

  /** タスクの実施日移動（描画優先: 即時反映、API は裏で。失敗時は再取得で戻す） */
  const taskMove = useCallback(
    (task: DashTask, date: string) => {
      setEditTask(null);
      setData((d) => {
        if (!d) return d;
        const upd = (t: DashTask) =>
          t.id === task.id ? { ...t, date } : t;
        return {
          ...d,
          todayTasks: d.todayTasks
            .map(upd)
            .filter((t) => t.id !== task.id || date <= d.today),
          kadai: d.kadai.map(upd),
        };
      });
      flash(`${date} に移しました`);
      (async () => {
        try {
          const r = await runMutation(
            'taskSetDate',
            { id: task.id, date },
            'タスクの日付変更'
          );
          if (r.status === 'queued') {
            flash('オフラインのため、接続が戻ったら送信します');
            return;
          }
          load();
        } catch {
          flash('移動に失敗しました');
          load();
        }
      })();
    },
    [flash, load]
  );

  /** タスクの削除（描画優先） */
  const taskDeleteReq = useCallback(
    (task: DashTask) => {
      setEditTask(null);
      setData((d) =>
        d
          ? {
              ...d,
              todayTasks: d.todayTasks.filter((t) => t.id !== task.id),
              kadai: d.kadai.filter((t) => t.id !== task.id),
            }
          : d
      );
      flash('削除しました');
      (async () => {
        try {
          const r = await runMutation(
            'taskDelete',
            { id: task.id },
            'タスクの削除'
          );
          if (r.status === 'queued') {
            flash('オフラインのため、接続が戻ったら送信します');
            return;
          }
          load();
        } catch {
          flash('削除に失敗しました');
          load();
        }
      })();
    },
    [flash, load]
  );

  /** 記録の編集保存（描画優先: 開始/終了は ISO 化して即時反映） */
  const recordSave = useCallback(
    (record: DashRecord, v: RecordSaveValues) => {
      setEditRecord(null);
      const conv = (s: string) => (s ? toIsoLocal(s) : null);
      const updated: DashRecord = {
        ...record,
        name: v.name,
        start: conv(v.start),
        end: conv(v.end),
        memo: v.memo,
        subject: v.subject,
      };
      setData((d) =>
        d
          ? {
              ...d,
              todayRecords: d.todayRecords.map((r) =>
                r.id === record.id ? updated : r
              ),
            }
          : d
      );
      const cur = getOpenRecord();
      if (cur && cur.id === record.id) {
        setOpenRecordLocal(updated.end ? null : updated);
      }
      flash('記録を保存しました');
      (async () => {
        try {
          const r = await runMutation(
            'recordUpdate',
            {
              id: record.id,
              name: v.name,
              start: v.start,
              end: v.end,
              memo: v.memo,
              subject: v.subject,
            },
            '記録の編集'
          );
          if (r.status === 'queued') {
            flash('オフラインのため、接続が戻ったら送信します');
            return;
          }
          load();
        } catch (e) {
          flash('保存に失敗しました' + errorReason(e));
          load();
        }
      })();
    },
    [flash, load]
  );

  const { overdue, todays } = useMemo(() => {
    if (!data) return { overdue: [] as DashTask[], todays: [] as DashTask[] };
    const ov = data.todayTasks.filter(
      (t) => !t.done && t.date && t.date.slice(0, 10) < data.today
    );
    const td = data.todayTasks.filter(
      (t) => !(!t.done && t.date && t.date.slice(0, 10) < data.today)
    );
    return { overdue: ov, todays: td };
  }, [data]);

  const doneN = todays.filter((t) => t.done).length;
  const progress = todays.length ? doneN / todays.length : 0;

  // タイマーの選択肢（Web の taskOptionsWithMaterial と同じ規則）
  const taskOptions = useMemo(() => {
    if (!data) return [] as { v: string; label: string }[];
    const matOf: Record<string, string> = {};
    for (const t of data.todayTasks) {
      if (!(t.title in matOf)) matOf[t.title] = t.material || t.parent || '';
    }
    return data.taskOptions.map((title) => {
      const m = matOf[title];
      return {
        v: title,
        label: m && !title.startsWith(m) ? `${m} | ${title}` : title,
      };
    });
  }, [data]);
  const selLabel = taskOptions.find((o) => o.v === sel)?.label || '';

  if (!data) {
    return (
      <View style={[common.screen, styles.center]}>
        {err ? (
          <>
            <Text style={styles.errText}>{err}</Text>
            <Btn label="再読み込み" onPress={load} style={{ paddingHorizontal: 28 }} />
          </>
        ) : (
          <ActivityIndicator color={C.blue} size="large" />
        )}
      </View>
    );
  }

  const recTotal = data.todayRecords.reduce((a, r) => {
    if (!r.start || !r.end) return a;
    return a + Math.max(0, Math.round((Date.parse(r.end) - Date.parse(r.start)) / 60000));
  }, 0);

  // Phase 9: 計測中セッションを「今日の記録」リストにも即時表示する。
  // タイマーカードと同じ単一ストア（timerStore）を見て、先頭にライブ行として
  // 合流させる（従来はタイマーカードにしか出ず、リストは停止後にしか
  // 更新されなかった）。サーバー取得済みの一覧に同じ id があれば重複させない。
  const displayRecords = (() => {
    if (!open || !open.start) return data.todayRecords;
    if (open.start.slice(0, 10) !== data.today) return data.todayRecords;
    if (data.todayRecords.some((r) => r.id === open.id)) return data.todayRecords;
    return [open, ...data.todayRecords];
  })();

  return (
    <View style={common.screen}>
      <ScrollView
        contentContainerStyle={{
          paddingBottom: bottomClearance,
          paddingTop: insets.top,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={C.blue}
            title="再同期中"
            titleColor={C.slate}
          />
        }
        {...webPull.touchHandlers}
      >
        {/* ヘッダー（Web の .head）。≥820px では Web と同じく
            コンテンツ枠いっぱいに広げる（縮小中央寄せはスマホ幅だけ） */}
        <View
          style={[styles.header, winW >= 820 && { alignSelf: 'stretch' }]}
        >
          <Text style={styles.dateText}>{fmtDateJa(data.today)}の勉強</Text>
          {data.weekMinutes != null && (
            <View style={styles.streak}>
              <StreakClockIcon />
              <Text style={styles.streakText}>
                今週の学習時間{' '}
                <Text style={styles.streakBold}>
                  {fmtDurMin(data.weekMinutes) || '0分'}
                </Text>
              </Text>
            </View>
          )}
          {todays.length > 0 && (
            <View style={styles.pbarWrap}>
              <ProgressBar ratio={progress} />
              <Text style={styles.pbarPct}>{Math.round(progress * 100)}%</Text>
            </View>
          )}
        </View>

        {/* Phase 47: キャッシュ表示中の案内（オフライン起動など） */}
        {cachedAt != null && (
          <View style={styles.offlineNotice}>
            <Text style={styles.offlineNoticeText}>
              {offlineNoticeText(cachedAt, data.today)}
            </Text>
            <Pressable onPress={() => void requestResync('all')} hitSlop={8}>
              <Text style={styles.offlineRetry}>再読み込み</Text>
            </Pressable>
          </View>
        )}

        {/* タイマー */}
        <View style={[common.card, { marginTop: 0 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>学習タイマー</Text>
            <Pressable
              style={styles.focusBtn}
              onPress={() => setFocusOpen(true)}
              hitSlop={6}
              accessibilityLabel="フォーカスモード"
            >
              <FocusIcon />
            </Pressable>
          </View>
          {session ? (
            <View>
              <View style={styles.tnameRow}>
                {session.state === 'running' ? (
                  <LiveDot size={8} />
                ) : (
                  <Text style={styles.pausedMark}>一時停止中</Text>
                )}
                <Text style={styles.tname} numberOfLines={1}>
                  {session.material && !session.name.startsWith(session.material)
                    ? `${session.material} | ${session.name}`
                    : session.name}
                </Text>
                <Text style={styles.tstart}>
                  {session.state === 'running'
                    ? `${fmtTime(open?.start)} 開始`
                    : '再開できます'}
                </Text>
              </View>
              <SessionElapsed session={session} />
              <View style={styles.timerBtnRow}>
                {session.state === 'running' ? (
                  <Btn
                    label="一時停止"
                    variant="ghost"
                    onPress={() => void pause()}
                    style={{ flex: 1 }}
                  />
                ) : (
                  <Btn
                    label="再開する"
                    variant="blue"
                    onPress={() => void resume()}
                    style={{ flex: 1 }}
                  />
                )}
                <Btn
                  label="終了する"
                  variant="ghost"
                  onPress={() => void stop()}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          ) : (
            <View>
              <View style={{ marginTop: 4 }}>
                <PickerField
                  value={selLabel}
                  options={['未選択', ...taskOptions.map((o) => o.label)]}
                  onChange={(label) => {
                    const found = taskOptions.find((o) => o.label === label);
                    setSel(found ? found.v : '');
                  }}
                />
              </View>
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
              <Btn
                label="はじめる"
                variant="blue"
                onPress={startFromTimer}
                style={[styles.startBtn, { marginTop: 12 }]}
              />
            </View>
          )}
        </View>

        {/* 遅れているタスク */}
        {overdue.length > 0 && (
          <View style={common.card}>
            <GlassFill radius={26} />
            <View style={common.cardHead}>
              <Text style={common.cardTitle}>
                遅れているタスク（{overdue.length}件）
              </Text>
            </View>
            {overdue.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                meta={overdueMetaParts(t, data.today)}
                onToggle={toggle}
                onStart={startTask}
                onEdit={setEditTask}
              />
            ))}
          </View>
        )}

        {/* 今日のタスク */}
        <View style={common.card}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>今日のタスク</Text>
            <Text style={common.cardTotal}>
              {doneN} / {todays.length}件
            </Text>
          </View>
          {todays.length === 0 ? (
            <Text style={common.empty}>今日のタスクはありません</Text>
          ) : (
            todays.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                meta={taskMetaParts(t)}
                onToggle={toggle}
                onStart={startTask}
                onEdit={setEditTask}
              />
            ))
          )}
        </View>

        {/* 今日の記録 */}
        <View style={common.card}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>今日の記録</Text>
            {data.todayRecords.length > 0 && (
              <Text style={common.cardTotal}>合計 {fmtDurMin(recTotal)}</Text>
            )}
          </View>
          {displayRecords.length === 0 ? (
            <Text style={common.empty}>今日の記録はまだありません</Text>
          ) : (
            displayRecords.map((r) => (
              <RecordRow key={r.id} record={r} onEdit={setEditRecord} />
            ))
          )}
        </View>
      </ScrollView>
      <WebPullRefreshIndicator
        refreshing={refreshing}
        pullDistance={webPull.pullDistance}
        top={insets.top}
      />

      <TaskEditPopup
        task={editTask}
        today={data.today}
        onClose={() => setEditTask(null)}
        onDone={(m) => {
          setEditTask(null);
          flash(m);
          load();
        }}
        onRequestMove={taskMove}
        onRequestDelete={taskDeleteReq}
      />
      <RecordEditPopup
        record={editRecord}
        onClose={() => setEditRecord(null)}
        onDone={(m) => {
          setEditRecord(null);
          flash(m);
          load();
        }}
        onDelete={deleteRecord}
        onRequestSave={recordSave}
      />

      <FocusScreen
        visible={focusOpen}
        data={{ ...data, openRecord: open }}
        session={session}
        onExit={() => setFocusOpen(false)}
        onToggle={toggle}
        onStart={start}
        onStartTask={startTask}
        onPause={() => void pause()}
        onResume={() => void resume()}
        onStop={() => void stop()}
        onEditTask={setEditTask}
      />

      <Flash toast={toast} />
    </View>
  );
}

function RecordRow({
  record,
  onEdit,
}: {
  record: DashRecord;
  onEdit: (r: DashRecord) => void;
}) {
  const mins =
    record.start && record.end
      ? Math.max(0, Math.round((Date.parse(record.end) - Date.parse(record.start)) / 60000))
      : null;
  const isOpen = !!record.start && !record.end;
  const { pre, title } = recordLabelParts(record);
  const time =
    fmtTime(record.start) + (record.end ? ` – ${fmtTime(record.end)}` : ' –');
  return (
    <Pressable style={styles.recRow} onPress={() => onEdit(record)}>
      <View style={styles.recTop}>
        <Text style={styles.recName}>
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
        {isOpen ? (
          <View style={{ alignItems: 'flex-end', gap: 3 }}>
            <View style={styles.badgeLive}>
              <LiveDot size={6} />
              <Text style={styles.badgeLiveText}>計測中</Text>
            </View>
            {/* ライブ行: 経過時間がその場で進む */}
            {record.start ? (
              <Elapsed startIso={record.start} fontSize={13} />
            ) : null}
          </View>
        ) : (
          <Text style={styles.recDur}>{fmtDurMin(mins)}</Text>
        )}
      </View>
      <Text style={styles.recMeta}>{time}</Text>
      {record.memo ? <Text style={styles.recMemo}>{record.memo}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', gap: 14 },
  errText: { fontFamily: FONT, color: C.red, fontSize: 14 },
  // Phase 47: キャッシュ表示中の案内帯
  offlineNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 14,
    marginBottom: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  offlineNoticeText: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    flex: 1,
    lineHeight: 18,
  },
  offlineRetry: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: C.blue,
  },
  // .head: padding 24px 14px 30px。
  // Web では .head が margin:0 auto の flex 子のため、スマホ幅では中身幅に
  // 縮んで中央寄せになる（実測: 390px で幅 295px・x=48）。それを再現する。
  // ≥820px ではグリッド列いっぱいに広がるので alignSelf:'stretch' で上書き。
  header: {
    paddingHorizontal: 14,
    paddingTop: 24,
    paddingBottom: 30,
    alignSelf: 'center',
    maxWidth: '100%',
  },
  dateText: {
    fontFamily: FONT,
    fontSize: 27,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.54,
    lineHeight: 36,
  },
  streak: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
  },
  streakText: { fontFamily: FONT, fontSize: 13, color: C.slate },
  streakBold: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  pbarWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 18,
  },
  pbarTrack: {
    flex: 1,
    height: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(20,24,32,0.10)',
    overflow: 'hidden',
  },
  pbarFill: {
    height: '100%',
    width: '100%',
    borderRadius: 999,
    backgroundColor: C.blue,
    transformOrigin: 'left center',
  },
  pbarPct: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  // タイマー
  tnameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  pausedMark: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '700',
    color: C.blue,
  },
  timerBtnRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
  },
  tname: {
    fontFamily: FONT,
    fontSize: 16.5,
    fontWeight: '500',
    color: C.ink,
    flex: 1,
  },
  tstart: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  elapsed: {
    fontFamily: FONT,
    fontSize: 54,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.54,
    lineHeight: 65,
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  startBtn: { minHeight: 48 },
  // Phase 33: フリー開始の科目チップ上の小ラベル
  subjLabel: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '500',
    color: C.slate,
    letterSpacing: 0.48,
  },
  // Web の .icon-btn（36px 円・hair 枠・白 .55 地）: フォーカス画面への入口
  focusBtn: {
    marginLeft: 'auto',
    alignSelf: 'center',
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // 記録の行（.rec-row）
  recRow: { paddingVertical: 16, paddingHorizontal: 2, borderRadius: 8 },
  recTop: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  recName: {
    fontFamily: FONT,
    fontSize: 14.5,
    fontWeight: '500',
    color: C.ink,
    flex: 1,
    lineHeight: 22,
  },
  tmat: { color: C.slate, fontWeight: '600' },
  tsep: { color: 'rgba(90,100,117,0.5)', fontWeight: '400' },
  recDur: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '500',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  badgeLive: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: C.charcoal,
    paddingVertical: 3,
    paddingHorizontal: 10,
    borderRadius: 999,
  },
  badgeLiveText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 11.5,
    fontWeight: '500',
    letterSpacing: 0.69,
  },
  recMeta: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  recMemo: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.ink,
    marginTop: 3,
    lineHeight: 21,
  },
});
