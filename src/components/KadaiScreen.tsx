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
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ApiError,
  DashData,
  DashTask,
  FetchFailure,
  MonthResponse,
  sortTasksForDisplay,
} from '../lib/api';
import {
  CachedFetch,
  fetchDataWithCache,
  fetchMonthWithCache,
  loadMonthCache,
  useAutoRefetchWhenCached,
} from '../lib/dataCache';
import { cacheNoticeText } from '../lib/dataCachePlan';
import {
  MutationOutcome,
  applyPendingToData,
  applyPendingToTasks,
  getLastMutationAtMs,
  hasPendingAdds,
  queuedMessage,
  runMutation,
} from '../lib/offlineQueue';
import { errorReason } from '../lib/errors';
import { useAuth } from '../lib/AuthContext';
import {
  WEEK,
  daysBetween,
  fmtDateMd,
  fmtDurMin,
  pad,
  parseYmd,
  taskTodayJst,
} from '../lib/date';
import { syncOpenRecord } from '../lib/timerStore';
import { startTimer, timerStartBlockMessage } from '../lib/timerOps';
import { postHomeFlash, requestHomeTimerScroll } from '../lib/homeTimerScroll';
import { taskTimerStartInput } from '../lib/timerSessionPlan';
import { hapticSelection } from '../lib/haptics';
import { requestResync, useResyncHandler } from '../lib/resync';
import { createFetchGate } from '../lib/fetchGate';
import {
  applyWidgetPendingToData,
  noteDashData,
} from '../lib/widgetSync';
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
  const [ym, setYm] = useState(() => taskTodayJst().slice(0, 7));
  const [sel, setSel] = useState(() => taskTodayJst());
  const [cache, setCache] = useState<Record<string, MonthResponse>>({});
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [monthErr, setMonthErr] = useState('');
  // Phase 47: キャッシュ表示中の取得時刻（案内用）。月と /api/data で別々に持つ
  const [monthCachedAt, setMonthCachedAt] = useState<number | null>(null);
  const [dataCachedAt, setDataCachedAt] = useState<number | null>(null);
  // キャッシュに寄せた理由（通信断/サーバーエラー）。案内文の出し分け用
  const [monthFailure, setMonthFailure] = useState<FetchFailure | null>(null);
  const [dataFailure, setDataFailure] = useState<FetchFailure | null>(null);
  const monthInflightRef = useRef(
    new Map<string, Promise<CachedFetch<MonthResponse>>>()
  );
  const [toast, flash] = useFlash();
  const [addOpen, setAddOpen] = useState(false);
  const [editTask, setEditTask] = useState<DashTask | null>(null);
  // Phase 46: コントロールセンターの「課題追加」から musedash://kadai?add=1 で開く
  const params = useLocalSearchParams<{ add?: string }>();
  useFocusEffect(
    useCallback(() => {
      if (params.add === '1') {
        setMode('kadai');
        setAddOpen(true);
        router.setParams({ add: undefined });
      }
    }, [params.add])
  );

  // Phase 45: ウィジェット／バッジ／Live Activity へ最新データを渡す
  useEffect(() => {
    if (data) noteDashData(data);
  }, [data]);

  // 取得の世代判定: 古い取得結果が後から届いて上書きしない
  const fetchGateRef = useRef(createFetchGate());
  const loadDataRef = useRef<() => Promise<boolean>>(async () => false);
  const loadData = useCallback(async (): Promise<boolean> => {
    const generation = fetchGateRef.current.begin();
    const fetchStartedAt = Date.now();
    try {
      const r = await fetchDataWithCache();
      if (!fetchGateRef.current.isCurrent(generation)) return false;
      if (r.fromCache) {
        // 表示中の楽観表示は古いキャッシュで巻き戻さない
        setData((prev) => prev ?? applyWidgetPendingToData(applyPendingToData(r.data)));
        setDataCachedAt(r.cachedAt);
        setDataFailure(r.failure);
        return false;
      }
      // 取得開始後のローカル操作は取得結果へ重ねて巻き戻さない
      setData(applyWidgetPendingToData(applyPendingToData(r.data)));
      // 計測中セッションは単一ストアへ同期する（画面ごとの古い複製を参照しない）
      const keptLocal = syncOpenRecord(r.data.openRecord, fetchStartedAt);
      if (keptLocal || getLastMutationAtMs() > fetchStartedAt || hasPendingAdds()) {
        setTimeout(() => void loadDataRef.current(), 1500);
      }
      setDataCachedAt(null);
      setDataFailure(null);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await signOut();
      return false;
    }
  }, [signOut]);
  useEffect(() => {
    loadDataRef.current = loadData;
  }, [loadData]);

  /** 同じ月の取得を1本にまとめる（再同期と月表示 effect の二重取得防止） */
  const fetchMonthOnce = useCallback(
    (targetYm: string): Promise<CachedFetch<MonthResponse>> => {
      const existing = monthInflightRef.current.get(targetYm);
      if (existing) return existing;
      const run = fetchMonthWithCache(targetYm).finally(() => {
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

  // Phase 52: 月表示の取得。以前は cache を依存に入れていたため、
  // AsyncStorage キャッシュを state へ入れた瞬間に effect が再実行され、
  // cleanup で alive=false になって進行中の取得結果が捨てられていた
  // （取得が成功してもキャッシュ表示のままになる再発経路）。
  // 月が変わったときだけ走らせ、結果の反映は表示中の月かどうかで判定する。
  const ymRef = useRef(ym);
  useEffect(() => {
    ymRef.current = ym;
  }, [ym]);
  const cacheRef = useRef(cache);
  useEffect(() => {
    cacheRef.current = cache;
  }, [cache]);

  // Phase 52: 隣接月の先読み。表示中の月の取得が終わってから、裏で1月ずつ
  // 順番に取る（最初から並列に取ると表示中の月が遅くなるため）
  const prefetchedRef = useRef(new Set<string>());
  const prefetchNeighbors = useCallback(
    (target: string) => {
      const shiftYm = (s: string, n: number): string => {
        const y = Number(s.slice(0, 4));
        const m = Number(s.slice(5, 7)) + n;
        const yy = y + Math.floor((m - 1) / 12);
        const mm = (((m - 1) % 12) + 12) % 12 + 1;
        return `${yy}-${pad(mm)}`;
      };
      const neighbors = [shiftYm(target, 1), shiftYm(target, -1)].filter(
        (n) => !prefetchedRef.current.has(n) && !cacheRef.current[n]
      );
      if (!neighbors.length) return;
      neighbors.forEach((n) => prefetchedRef.current.add(n));
      setTimeout(() => {
        void (async () => {
          for (const n of neighbors) {
            try {
              const r = await fetchMonthOnce(n);
              setCache((prev) =>
                prev[n] ? prev : { ...prev, [n]: r.data }
              );
            } catch {
              /* 先読みの失敗は表示に影響させない */
            }
          }
        })();
      }, 800);
    },
    [fetchMonthOnce]
  );
  useEffect(() => {
    let cancelled = false;
    const target = ym;
    (async () => {
      if (!cacheRef.current[target]) {
        setLoading(true);
        setMonthErr('');
        // Phase 47: まずキャッシュを出してから取り直す（オフライン起動対策）。
        // 案内バナーは取得が実際に失敗したときだけ出す（取得中の誤表示防止）
        const c = await loadMonthCache(target);
        if (!cancelled && c) {
          setCache((prev) =>
            prev[target] ? prev : { ...prev, [target]: c.payload }
          );
        }
      }
      try {
        const r = await fetchMonthOnce(target);
        setCache((prev) => ({ ...prev, [target]: r.data }));
        if (cancelled || ymRef.current !== target) return;
        setMonthCachedAt(r.fromCache ? r.cachedAt : null);
        setMonthFailure(r.fromCache ? r.failure : null);
        if (!r.fromCache) {
          setMonthErr('');
          prefetchNeighbors(target);
        }
      } catch (e) {
        if (cancelled || ymRef.current !== target) return;
        if (e instanceof ApiError && e.status === 401) void signOut();
        else if (!cacheRef.current[target]) {
          setMonthErr('タスクを読み込めませんでした');
        }
      } finally {
        if (!cancelled && ymRef.current === target) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ym, fetchMonthOnce, signOut, prefetchNeighbors]);

  const reloadMonth = useCallback(async (): Promise<boolean> => {
    const [monthResult, dataOk] = await Promise.all([
      fetchMonthOnce(ym)
        .then((r) => {
          setCache((c) => ({ ...c, [ym]: r.data }));
          setMonthCachedAt(r.fromCache ? r.cachedAt : null);
          setMonthFailure(r.fromCache ? r.failure : null);
          if (!r.fromCache) setMonthErr('');
          return !r.fromCache;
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

  // キャッシュ表示中は手動再読み込みなしで自動再取得する
  // （間隔を空けたリトライ＋フォアグラウンド復帰時の即時再取得）
  useAutoRefetchWhenCached(
    monthCachedAt != null || dataCachedAt != null,
    reloadMonth
  );

  // タブに戻ってきたとき、キャッシュ表示中なら月データも即座に取り直す
  useFocusEffect(
    useCallback(() => {
      if (monthCachedAt != null || dataCachedAt != null) void reloadMonth();
    }, [monthCachedAt, dataCachedAt, reloadMonth])
  );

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
          setData(applyWidgetPendingToData(applyPendingToData(payload.data)));
          syncOpenRecord(payload.data.openRecord, payload.fetchedAtMs);
          setDataCachedAt(null);
          setDataFailure(null);
        } else {
          jobs.push(loadData());
        }
        if (nextCache[ym]) {
          setMonthCachedAt(null);
          setMonthFailure(null);
        } else {
          setLoading(true);
          jobs.push(
            fetchMonthOnce(ym)
              .then((r) => {
                setCache((c) => ({ ...c, [ym]: r.data }));
                setMonthCachedAt(r.fromCache ? r.cachedAt : null);
                setMonthFailure(r.fromCache ? r.failure : null);
                if (!r.fromCache) setMonthErr('');
                // Phase 47: キャッシュ表示は再同期の失敗として扱う
                // （表示は保ちつつ失敗トーストを出す）
                return !r.fromCache;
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
          flash(queuedMessage(r.queuedReason));
          return;
        }
        if (next) {
          flash('完了しました', {
            label: '元に戻す',
            onPress: () => {
              // 元に戻すも即時描画（通常の toggle と同じ楽観更新）
              setCache((c) => {
                const out: Record<string, MonthResponse> = {};
                for (const [k, v] of Object.entries(c)) {
                  out[k] = {
                    ...v,
                    tasks: v.tasks.map((t) =>
                      t.id === item.id ? { ...t, done: false } : t
                    ),
                    kadai: v.kadai.map((t) =>
                      t.id === item.id ? { ...t, done: false } : t
                    ),
                  };
                }
                return out;
              });
              setData((d) =>
                d
                  ? {
                      ...d,
                      kadai: d.kadai.map((t) =>
                        t.id === item.id ? { ...t, done: false } : t
                      ),
                      todayTasks: d.todayTasks.map((t) =>
                        t.id === item.id ? { ...t, done: false } : t
                      ),
                    }
                  : d
              );
              void runMutation(
                'toggle',
                { id: item.id, done: false },
                'タスクを未完了に戻す'
              ).catch(() => {
                flash('保存に失敗しました');
                reloadMonth();
              });
            },
          });
        }
      } catch (e) {
        flash('保存に失敗しました' + errorReason(e));
        reloadMonth();
      }
    },
    [flash, reloadMonth]
  );

  /**
   * タイマー開始（timerOps 経由）。押した瞬間にホームへ移動し、
   * タイマーカードが見える位置（最上部）までスクロールさせる
   * （本人指示 2026-12-12。フォーカスモードは開かない）。
   * 開始送信の完了は待たない（即時描画）。同期的に分かる
   * ブロック（計測中）の場合だけ移動せずメッセージを出す。
   * 送信結果の通知は移動後のホーム側で出す。
   */
  const start = useCallback(
    async (item: DashTask) => {
      hapticSelection(); // Phase 10: 開始の触覚
      const blocked = timerStartBlockMessage();
      if (blocked) {
        flash(blocked);
        return;
      }
      // 教材・科目の解決は taskTimerStartInput（元教材が無ければタスク自体が教材）
      const resultPromise = startTimer(taskTimerStartInput(item));
      requestHomeTimerScroll();
      router.navigate('/');
      const r = await resultPromise;
      if (r.status === 'blocked' || r.status === 'failed') {
        postHomeFlash(r.message || '開始に失敗しました');
        return;
      }
      if (r.status === 'queued') {
        postHomeFlash(queuedMessage(r.queuedReason));
        return;
      }
      postHomeFlash('タイマーを開始しました');
      loadData();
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
            flash(queuedMessage(r.queuedReason));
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
            flash(queuedMessage(r.queuedReason));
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
            flash(queuedMessage(r.queuedReason));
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
  // 月取得の結果が古くても、保留中のローカル操作で表示を守る
  const src = applyPendingToTasks(
    mode === 'kadai' ? pack.kadai : pack.tasks,
    mode
  );
  const dateOf = useCallback(
    (t: DashTask) => (mode === 'kadai' ? t.due || '' : t.date || '').slice(0, 10),
    [mode]
  );
  const dots = useMemo(
    () => new Set(src.map(dateOf).filter(Boolean)),
    [src, dateOf]
  );

  const today = data?.today || taskTodayJst();
  const overdueKadai = useMemo(
    () =>
      mode === 'kadai'
        ? sortTasksForDisplay(
            (data?.kadai || []).filter((k) => !k.done && (k.overdueDays || 0) > 0)
          )
        : [],
    [mode, data]
  );
  const overdueTasks = useMemo(
    () =>
      mode === 'tasks'
        ? sortTasksForDisplay(
            (data?.todayTasks || []).filter(
              (t) => !t.done && t.date && t.date.slice(0, 10) < today
            )
          )
        : [],
    [mode, data, today]
  );
  const overdueIds = useMemo(
    () =>
      new Set([...overdueKadai.map((k) => k.id), ...overdueTasks.map((t) => t.id)]),
    [overdueKadai, overdueTasks]
  );
  const dayItems = sortTasksForDisplay(
    src.filter((t) => dateOf(t) === sel && !overdueIds.has(t.id))
  );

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

        {/* Phase 47: キャッシュ表示中の案内（オフライン起動など） */}
        {(monthCachedAt ?? dataCachedAt) != null && (
          <View style={styles.offlineNotice}>
            <Text style={styles.offlineNoticeText}>
              {cacheNoticeText(
                (monthCachedAt ?? dataCachedAt) as number,
                today,
                monthCachedAt != null ? monthFailure : dataFailure
              )}
            </Text>
            <Pressable onPress={() => void requestResync('all')} hitSlop={8}>
              <Text style={styles.offlineRetry}>再読み込み</Text>
            </Pressable>
          </View>
        )}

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
                    tempId: t.id,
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
                    tempId: t.id,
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
        id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
          ? queuedMessage(r.queuedReason)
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
        id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
          ? queuedMessage(r.queuedReason)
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
  // Phase 47: キャッシュ表示中の案内帯
  offlineNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 4,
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
});
