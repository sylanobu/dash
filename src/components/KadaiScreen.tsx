import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ApiError,
  DashData,
  DashRecord,
  DashTask,
  MonthResponse,
  fetchData,
  fetchMonth,
} from '../lib/api';
import { MutationOutcome, runMutation } from '../lib/offlineQueue';
import { useAuth } from '../lib/AuthContext';
import {
  WEEK,
  daysBetween,
  fmtDateMd,
  fmtDurMin,
  nowIsoJst,
  pad,
  parseYmd,
  todayJst,
} from '../lib/date';
import {
  getOpenRecord,
  setOpenRecordLocal,
  syncOpenRecord,
} from '../lib/timerStore';
import { hapticSelection } from '../lib/haptics';
import { requestResync, useResyncHandler } from '../lib/resync';
import { noteDashData } from '../lib/widgetSync';
import { C, FONT, common } from '../lib/theme';
import { useTabBarClearance } from '../lib/useTabBarClearance';
import { TaskEditPopup } from './EditPopups';
import { DateField, Fld, Input, MonthGrid, Popup, Seg, UnitInput } from './fields';
import {
  WebPullRefreshIndicator,
  useWebPullToRefresh,
} from './PullToRefresh';
import { Btn, Flash, MetaPart, PlusIcon, TaskRow, useFlash } from './ui';

type Mode = 'tasks' | 'kadai';

function taskMetaParts(t: DashTask): MetaPart[] {
  const parts: MetaPart[] = [];
  if (t.est) parts.push({ key: 'est', text: `目安 ${fmtDurMin(t.est)}` });
  if (t.subject) parts.push({ key: 'sub', text: t.subject });
  return parts;
}

function overdueMetaParts(t: DashTask, today: string): MetaPart[] {
  const dd = daysBetween((t.date || '').slice(0, 10), today);
  return [
    { key: 'over', text: `${dd}日超過`, kind: 'over' },
    { key: 'date', text: `${fmtDateMd(t.date)}の分` },
  ].concat(taskMetaParts(t)) as MetaPart[];
}

/** Web の kadaiMeta: 提出 → 実施 → 超過 → AI判定待ち → 目安 */
function kadaiMetaParts(k: DashTask): MetaPart[] {
  const parts: MetaPart[] = [];
  if (k.due) parts.push({ key: 'due', text: `提出 ${fmtDateMd(k.due)}` });
  if (k.date) parts.push({ key: 'date', text: `実施 ${fmtDateMd(k.date)}` });
  if (k.overdueDays)
    parts.push({ key: 'over', text: `${k.overdueDays}日超過`, kind: 'over' });
  if (k.waitingAi) parts.push({ key: 'ai', text: 'AI判定待ち', kind: 'ai' });
  if (k.est) parts.push({ key: 'est', text: `目安 ${fmtDurMin(k.est)}` });
  return parts;
}

export default function KadaiScreen() {
  const { signOut } = useAuth();
  const insets = useSafeAreaInsets();
  const bottomClearance = useTabBarClearance(30);
  const [data, setData] = useState<DashData | null>(null);
  const [mode, setMode] = useState<Mode>('tasks');
  const [ym, setYm] = useState(() => todayJst().slice(0, 7));
  const [sel, setSel] = useState(() => todayJst());
  const [cache, setCache] = useState<Record<string, MonthResponse>>({});
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [monthErr, setMonthErr] = useState('');
  const monthInflightRef = useRef(
    new Map<string, Promise<MonthResponse>>()
  );
  const [toast, flash] = useFlash();
  const [addOpen, setAddOpen] = useState(false);
  const [editTask, setEditTask] = useState<DashTask | null>(null);

  // Phase 45: ウィジェット／バッジ／Live Activity へ最新データを渡す
  useEffect(() => {
    if (data) noteDashData(data);
  }, [data]);

  const loadData = useCallback(async (): Promise<boolean> => {
    try {
      const d = await fetchData();
      setData(d);
      // 計測中セッションは単一ストアへ同期する（画面ごとの古い複製を参照しない）
      syncOpenRecord(d.openRecord);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await signOut();
      return false;
    }
  }, [signOut]);

  /** 同じ月の取得を1本にまとめる（再同期と月表示 effect の二重取得防止） */
  const fetchMonthOnce = useCallback(
    (targetYm: string): Promise<MonthResponse> => {
      const existing = monthInflightRef.current.get(targetYm);
      if (existing) return existing;
      const run = fetchMonth(targetYm).finally(() => {
        if (monthInflightRef.current.get(targetYm) === run) {
          monthInflightRef.current.delete(targetYm);
        }
      });
      monthInflightRef.current.set(targetYm, run);
      return run;
    },
    []
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadData();
  }, [loadData]);

  // タブに戻ってきたら再取得してストアも最新化する
  // （ホームで止めたセッションが課題タブに残り続けるバグの再発防止）
  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  useEffect(() => {
    let alive = true;
    if (!cache[ym]) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(true);
      setMonthErr('');
      fetchMonthOnce(ym)
        .then((j) => {
          if (alive) {
            setCache((c) => ({ ...c, [ym]: j }));
            setLoading(false);
          }
        })
        .catch((e) => {
          if (!alive) return;
          setLoading(false);
          if (e instanceof ApiError && e.status === 401) void signOut();
          else setMonthErr('タスクを読み込めませんでした');
        });
    }
    return () => {
      alive = false;
    };
  }, [ym, cache, fetchMonthOnce, signOut]);

  const reloadMonth = useCallback(async (): Promise<boolean> => {
    const [monthResult, dataOk] = await Promise.all([
      fetchMonthOnce(ym)
        .then((j) => {
          setCache((c) => ({ ...c, [ym]: j }));
          setMonthErr('');
          return true;
        })
        .catch((e) => {
          if (e instanceof ApiError && e.status === 401) void signOut();
          else setMonthErr('タスクを読み込めませんでした');
          return false;
        }),
      loadData(),
    ]);
    return monthResult && dataOk;
  }, [ym, fetchMonthOnce, loadData, signOut]);

  // Phase 42: 引っ張り再同期／すべて再同期では月キャッシュを全て捨て、
  // 表示中の月を取り直す（他月は次に表示したときに取り直される）。
  useResyncHandler(
    'kadai',
    useCallback(
      async (payload) => {
        const nextCache: Record<string, MonthResponse> = {};
        if (payload.month && payload.ym) {
          nextCache[payload.ym] = payload.month;
        }
        setCache(nextCache);
        setMonthErr('');

        const jobs: Promise<boolean>[] = [];
        if (payload.data) {
          setData(payload.data);
          syncOpenRecord(payload.data.openRecord);
        } else {
          jobs.push(loadData());
        }
        if (!nextCache[ym]) {
          setLoading(true);
          jobs.push(
            fetchMonthOnce(ym)
              .then((j) => {
                setCache((c) => ({ ...c, [ym]: j }));
                return true;
              })
              .catch((e) => {
                if (e instanceof ApiError && e.status === 401) {
                  void signOut();
                } else {
                  setMonthErr('タスクを読み込めませんでした');
                }
                return false;
              })
              .finally(() => setLoading(false))
          );
        }
        const results = await Promise.all(jobs);
        if (results.some((ok) => !ok)) {
          throw new Error('課題の再同期に失敗しました');
        }
      },
      [ym, fetchMonthOnce, loadData, signOut]
    )
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await requestResync('kadai');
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
      setCache((c) => {
        const out: Record<string, MonthResponse> = {};
        for (const [k, v] of Object.entries(c)) {
          out[k] = {
            ...v,
            tasks: v.tasks.map((t) => (t.id === item.id ? { ...t, done: next } : t)),
            kadai: v.kadai.map((t) => (t.id === item.id ? { ...t, done: next } : t)),
          };
        }
        return out;
      });
      setData((d) =>
        d
          ? {
              ...d,
              kadai: d.kadai.map((t) => (t.id === item.id ? { ...t, done: next } : t)),
              todayTasks: d.todayTasks.map((t) =>
                t.id === item.id ? { ...t, done: next } : t
              ),
            }
          : d
      );
      try {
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
              reloadMonth();
            },
          });
        }
      } catch {
        flash('保存に失敗しました');
        reloadMonth();
      }
    },
    [flash, reloadMonth]
  );

  /**
   * タイマー開始（描画優先＋単一ストア判定）。
   * バグ修正: 以前はこの画面が保持する data.openRecord（マウント時に取得した
   * 複製）で判定していたため、ホームで終了しても古いセッションが残り、
   * 2回目以降の開始が「計測中です」でブロックされた。判定・保持は全画面
   * 共通の timerStore に統一し、取得のたびに syncOpenRecord で最新化する。
   */
  const start = useCallback(
    (item: DashTask) => {
      if (getOpenRecord()) {
        flash('計測中です。止めてから開始してください');
        return;
      }
      const temp: DashRecord = {
        id: `temp-${Date.now()}`,
        name: item.title,
        start: nowIsoJst(),
        end: null,
        memo: '',
        materialId: item.materialId ?? null,
        material: item.material || '',
        subject: '',
      };
      setOpenRecordLocal(temp);
      hapticSelection(); // Phase 10: 開始の触覚
      // Phase 9: 別タブから開始したらホームへ移動して実行中タイマーを見せる
      router.navigate('/');
      (async () => {
        try {
          const r = await runMutation<{ id: string }>(
            'recordStart',
            {
              name: item.title,
              materialId: item.materialId ?? null,
              subject: '',
              tempId: temp.id,
              startedAt: temp.start as string,
              material: item.material || '',
            },
            'タイマー開始'
          );
          if (r.status === 'queued') {
            flash('オフラインのため、接続が戻ったら送信します');
            return;
          }
          if (r.value?.id && getOpenRecord()?.id === temp.id) {
            setOpenRecordLocal({ ...temp, id: r.value.id });
          }
          flash('タイマーを開始しました');
          loadData();
        } catch {
          if (getOpenRecord()?.id === temp.id) setOpenRecordLocal(null);
          flash('開始に失敗しました');
        }
      })();
    },
    [flash, loadData]
  );

  /** キャッシュ全月分へ fn を適用する */
  const mapCache = useCallback(
    (fn: (v: MonthResponse) => MonthResponse) => {
      setCache((c) => {
        const out: Record<string, MonthResponse> = {};
        for (const [k, v] of Object.entries(c)) out[k] = fn(v);
        return out;
      });
    },
    []
  );

  /** 一時タスクを月キャッシュ＋ダッシュボード側へ即時挿入する */
  const insertLocalTask = useCallback(
    (t: DashTask, kind: 'kadai' | 'tasks') => {
      const key = ((kind === 'kadai' ? t.due || t.date : t.date) || '').slice(0, 7);
      if (key) {
        setCache((c) =>
          c[key]
            ? {
                ...c,
                [key]: {
                  ...c[key],
                  [kind]: [...c[key][kind], t],
                },
              }
            : c
        );
      }
      setData((d) => {
        if (!d) return d;
        if (kind === 'kadai') return { ...d, kadai: [...d.kadai, t] };
        return t.date === d.today
          ? { ...d, todayTasks: [...d.todayTasks, t] }
          : d;
      });
    },
    []
  );

  /** 一時タスクを取り除く（追加失敗時のロールバック用） */
  const removeLocalTask = useCallback(
    (id: string) => {
      mapCache((v) => ({
        ...v,
        tasks: v.tasks.filter((t) => t.id !== id),
        kadai: v.kadai.filter((t) => t.id !== id),
      }));
      setData((d) =>
        d
          ? {
              ...d,
              todayTasks: d.todayTasks.filter((t) => t.id !== id),
              kadai: d.kadai.filter((t) => t.id !== id),
            }
          : d
      );
    },
    [mapCache]
  );

  /** 追加の描画優先フロー: 即挿入→即閉じ、API は裏で（失敗時は除去＋トースト） */
  const addLocal = useCallback(
    (
      t: DashTask,
      kind: 'kadai' | 'tasks',
      call: () => Promise<MutationOutcome<unknown>>,
      msg: string
    ) => {
      insertLocalTask(t, kind);
      setAddOpen(false);
      flash(msg);
      (async () => {
        try {
          const r = await call();
          if (r.status === 'queued') {
            // Phase 44: 未送信。一時タスクは残し、送信後の再同期で実タスクに替わる
            flash('オフラインのため、接続が戻ったら送信します');
            return;
          }
          reloadMonth();
        } catch {
          removeLocalTask(t.id);
          flash('追加に失敗しました');
        }
      })();
    },
    [flash, insertLocalTask, reloadMonth, removeLocalTask]
  );

  /** タスクの実施日移動（描画優先） */
  const taskMoveLocal = useCallback(
    (task: DashTask, date: string) => {
      setEditTask(null);
      const kind: 'kadai' | 'tasks' = mode === 'kadai' ? 'kadai' : 'tasks';
      setCache((c) => {
        const out: Record<string, MonthResponse> = {};
        let found: DashTask | null = null;
        for (const [k, v] of Object.entries(c)) {
          out[k] = {
            ...v,
            tasks: v.tasks.filter((t) => {
              if (t.id === task.id) found = t;
              return t.id !== task.id;
            }),
            kadai: v.kadai.filter((t) => {
              if (t.id === task.id) found = t;
              return t.id !== task.id;
            }),
          };
        }
        const moved: DashTask = { ...(found || task), date };
        const targetYm = date.slice(0, 7);
        if (out[targetYm]) {
          out[targetYm] = {
            ...out[targetYm],
            [kind]: [...out[targetYm][kind], moved],
          };
        }
        return out;
      });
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
          reloadMonth();
        } catch {
          flash('移動に失敗しました');
          reloadMonth();
        }
      })();
    },
    [flash, mode, reloadMonth]
  );

  /** タスクの削除（描画優先） */
  const taskDeleteLocal = useCallback(
    (task: DashTask) => {
      setEditTask(null);
      removeLocalTask(task.id);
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
          reloadMonth();
        } catch {
          flash('削除に失敗しました');
          reloadMonth();
        }
      })();
    },
    [flash, reloadMonth, removeLocalTask]
  );

  const pack = cache[ym] || { ym, tasks: [], kadai: [] };
  const src = mode === 'kadai' ? pack.kadai : pack.tasks;
  const dateOf = useCallback(
    (t: DashTask) => (mode === 'kadai' ? t.due || '' : t.date || '').slice(0, 10),
    [mode]
  );
  const dots = useMemo(
    () => new Set(src.map(dateOf).filter(Boolean)),
    [src, dateOf]
  );

  const today = data?.today || todayJst();
  const overdueKadai = useMemo(
    () =>
      mode === 'kadai'
        ? (data?.kadai || []).filter((k) => !k.done && (k.overdueDays || 0) > 0)
        : [],
    [mode, data]
  );
  const overdueTasks = useMemo(
    () =>
      mode === 'tasks'
        ? (data?.todayTasks || []).filter(
            (t) => !t.done && t.date && t.date.slice(0, 10) < today
          )
        : [],
    [mode, data, today]
  );
  const overdueIds = useMemo(
    () =>
      new Set([...overdueKadai.map((k) => k.id), ...overdueTasks.map((t) => t.id)]),
    [overdueKadai, overdueTasks]
  );
  const dayItems = src.filter((t) => dateOf(t) === sel && !overdueIds.has(t.id));

  const moveMonth = (nym: string) => {
    setYm(nym);
    const lastDay = new Date(
      Number(nym.slice(0, 4)),
      Number(nym.slice(5, 7)),
      0
    ).getDate();
    setSel(`${nym}-${pad(Math.min(Number(sel.slice(8)) || 1, lastDay))}`);
  };
  const pickDay = (ymd: string) => {
    if (ymd.slice(0, 7) !== ym) setYm(ymd.slice(0, 7));
    setSel(ymd);
  };

  const selD = parseYmd(sel);
  const head = `${Number(sel.slice(5, 7))}月${Number(sel.slice(8))}日（${WEEK[selD.getDay()]}）の${mode === 'tasks' ? 'タスク' : '課題'}`;

  const row = (t: DashTask, meta: MetaPart[]) => (
    <TaskRow
      key={t.id}
      task={t}
      meta={meta}
      small
      onToggle={toggle}
      onStart={start}
      onEdit={setEditTask}
    />
  );

  return (
    <View style={common.screen}>
      <ScrollView
        contentContainerStyle={{
          paddingBottom: bottomClearance,
          paddingHorizontal: 14,
          paddingTop: 4 + insets.top,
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
        {/* .list-head: セグメント + 青い追加ボタン */}
        <View style={styles.listHead}>
          <View style={{ flex: 1 }}>
            <Seg
              value={mode}
              options={[
                ['tasks', 'タスク一覧'],
                ['kadai', '課題'],
              ]}
              onChange={(v) => setMode(v)}
            />
          </View>
          <Pressable
            style={styles.addBtn}
            onPress={() => setAddOpen(true)}
            hitSlop={6}
            accessibilityLabel={mode === 'tasks' ? 'タスクを追加' : '課題を追加'}
          >
            <PlusIcon size={16} />
          </Pressable>
        </View>

        <View style={{ marginTop: 8 }}>
          <MonthGrid
            ym={ym}
            selected={sel}
            dots={dots}
            todayMark={today}
            onMoveMonth={moveMonth}
            onPick={pickDay}
          />
        </View>

        {!!monthErr && !cache[ym] && (
          <View style={{ alignItems: 'center', paddingVertical: 14 }}>
            <Text style={{ fontFamily: FONT, fontSize: 13, color: C.red }}>
              {monthErr}
            </Text>
            <Pressable
              onPress={() => void reloadMonth()}
              hitSlop={8}
              style={{ marginTop: 8 }}
            >
              <Text
                style={{
                  fontFamily: FONT,
                  fontSize: 13,
                  fontWeight: '600',
                  color: C.blue,
                }}
              >
                再読み込み
              </Text>
            </Pressable>
          </View>
        )}

        {overdueTasks.length > 0 && (
          <>
            <Text style={styles.dayHead}>
              遅れているタスク（{overdueTasks.length}件）
            </Text>
            {overdueTasks.map((t) => row(t, overdueMetaParts(t, today)))}
          </>
        )}
        {overdueKadai.length > 0 && (
          <>
            <Text style={styles.dayHead}>期限を過ぎた課題</Text>
            {overdueKadai.map((k) => row(k, kadaiMetaParts(k)))}
          </>
        )}

        <Text style={styles.dayHead}>{head}</Text>
        {loading && dayItems.length === 0 ? (
          <View style={{ paddingVertical: 16, alignItems: 'center' }}>
            <ActivityIndicator color={C.blue} />
          </View>
        ) : dayItems.length === 0 ? (
          <Text style={common.empty}>
            {mode === 'tasks'
              ? 'この日のタスクはありません'
              : 'この日の課題はありません'}
          </Text>
        ) : (
          dayItems.map((t) =>
            row(t, mode === 'kadai' ? kadaiMetaParts(t) : taskMetaParts(t))
          )
        )}
      </ScrollView>
      <WebPullRefreshIndicator
        refreshing={refreshing}
        pullDistance={webPull.pullDistance}
        top={insets.top}
      />

      {mode === 'kadai' ? (
        <KadaiAddPopup
          visible={addOpen}
          today={today}
          onClose={() => setAddOpen(false)}
          onDone={(m) => {
            setAddOpen(false);
            flash(m);
            reloadMonth();
          }}
          onLocalAdd={(t) =>
            addLocal(
              t,
              'kadai',
              () =>
                runMutation(
                  'kadaiAdd',
                  {
                    title: t.title,
                    due: t.due || '',
                    est: t.est != null ? String(t.est) : '',
                    date: t.date || '',
                  },
                  '課題の追加'
                ),
              '課題を追加しました'
            )
          }
        />
      ) : (
        <FreeAddPopup
          visible={addOpen}
          today={today}
          onClose={() => setAddOpen(false)}
          onDone={(m) => {
            setAddOpen(false);
            flash(m);
            reloadMonth();
          }}
          onLocalAdd={(t) =>
            addLocal(
              t,
              'tasks',
              () =>
                runMutation(
                  'freetaskAdd',
                  {
                    title: t.title,
                    date: t.date || '',
                    est: t.est != null ? String(t.est) : '',
                  },
                  'フリータスクの追加'
                ),
              'フリータスクを追加しました'
            )
          }
        />
      )}
      <TaskEditPopup
        task={editTask}
        today={today}
        onClose={() => setEditTask(null)}
        onDone={(m) => {
          setEditTask(null);
          flash(m);
          reloadMonth();
        }}
        onRequestMove={taskMoveLocal}
        onRequestDelete={taskDeleteLocal}
      />
      <Flash toast={toast} />
    </View>
  );
}

/* ---------- 課題追加（Web 版 KadaiAddPopup: 提出期限+目安時間は横並び） ---------- */
function KadaiAddPopup({
  visible,
  today,
  onClose,
  onDone,
  onLocalAdd,
}: {
  visible: boolean;
  today: string;
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Phase 7 楽観追加: 一時タスクを即時挿入する */
  onLocalAdd?: (t: DashTask) => void;
}) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [est, setEst] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!title.trim()) return;
    if (onLocalAdd) {
      // 描画優先: 一時タスクを即時挿入して閉じる（API は呼び出し側が裏で実行）
      onLocalAdd({
        id: `temp-${Date.now()}`,
        title: title.trim(),
        done: false,
        due,
        date,
        subject: '',
        material: '',
        materialId: null,
        parentId: null,
        parent: '',
        est: est ? Number(est) : null,
        created: today,
        hasChildren: false,
        waitingAi: !date,
        overdueDays: 0,
      });
      setTitle('');
      setDue('');
      setEst('');
      setDate('');
      return;
    }
    setBusy(true);
    try {
      const r = await runMutation(
        'kadaiAdd',
        { title: title.trim(), due, est, date },
        '課題の追加'
      );
      setTitle('');
      setDue('');
      setEst('');
      setDate('');
      onDone(
        r.status === 'queued'
          ? 'オフラインのため、接続が戻ったら送信します'
          : '課題を追加しました'
      );
    } catch {
      onDone('追加に失敗しました');
    }
    setBusy(false);
  };
  return (
    <Popup visible={visible} title="課題を追加" onClose={onClose}>
      <Fld label="課題名">
        <Input
          value={title}
          onChangeText={setTitle}
          placeholder="例：Aim High ⑮ 提出"
        />
      </Fld>
      <View style={styles.flexRow}>
        <View style={{ flex: 1 }}>
          <Fld label="提出期限">
            <DateField value={due} onChange={setDue} clearable />
          </Fld>
        </View>
        <View style={{ flex: 1 }}>
          <Fld label="目安時間（分・任意）">
            <UnitInput
              unit="分"
              value={est}
              onChangeText={setEst}
              placeholder="30"
              keyboardType="number-pad"
            />
          </Fld>
        </View>
      </View>
      <Fld label="実施日（任意・空欄なら夜にAIが決めます）">
        <DateField value={date} onChange={setDate} clearable placeholder="未設定" />
      </Fld>
      <Btn
        label="追加する"
        variant="blue"
        disabled={busy}
        onPress={submit}
        style={{ marginTop: 16 }}
      />
    </Popup>
  );
}

/* ---------- フリータスク追加（Web 版 FreeAddPopup: 実施日+目安時間は横並び） ---------- */
function FreeAddPopup({
  visible,
  today,
  onClose,
  onDone,
  onLocalAdd,
}: {
  visible: boolean;
  today: string;
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Phase 7 楽観追加: 一時タスクを即時挿入する */
  onLocalAdd?: (t: DashTask) => void;
}) {
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(today);
  const [est, setEst] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!title.trim()) return;
    if (onLocalAdd) {
      // 描画優先: 一時タスクを即時挿入して閉じる（API は呼び出し側が裏で実行）
      onLocalAdd({
        id: `temp-${Date.now()}`,
        title: title.trim(),
        done: false,
        due: '',
        date,
        subject: '',
        material: '',
        materialId: null,
        parentId: null,
        parent: '',
        est: est ? Number(est) : null,
        created: today,
        hasChildren: false,
        free: true,
        overdueDays: 0,
      });
      setTitle('');
      setEst('');
      return;
    }
    setBusy(true);
    try {
      const r = await runMutation(
        'freetaskAdd',
        { title: title.trim(), date, est },
        'フリータスクの追加'
      );
      setTitle('');
      setEst('');
      onDone(
        r.status === 'queued'
          ? 'オフラインのため、接続が戻ったら送信します'
          : 'フリータスクを追加しました'
      );
    } catch {
      onDone('追加に失敗しました');
    }
    setBusy(false);
  };
  return (
    <Popup visible={visible} title="フリータスクを追加" onClose={onClose}>
      <Fld label="タスク名">
        <Input value={title} onChangeText={setTitle} placeholder="例：本を返す" />
      </Fld>
      <View style={styles.flexRow}>
        <View style={{ flex: 1 }}>
          <Fld label="実施日">
            <DateField value={date} onChange={setDate} clearable />
          </Fld>
        </View>
        <View style={{ flex: 1 }}>
          <Fld label="目安時間（分・任意）">
            <UnitInput
              unit="分"
              value={est}
              onChangeText={setEst}
              placeholder="30"
              keyboardType="number-pad"
            />
          </Fld>
        </View>
      </View>
      <Btn
        label="追加する"
        variant="blue"
        disabled={busy}
        onPress={submit}
        style={{ marginTop: 16 }}
      />
    </Popup>
  );
}

const styles = StyleSheet.create({
  listHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  addBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: C.blue,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  dayHead: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 0.45,
    marginTop: 14,
    marginBottom: 2,
  },
  flexRow: { flexDirection: 'row', gap: 10 },
});
