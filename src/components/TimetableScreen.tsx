/* eslint-disable react-hooks/immutability -- Reanimated の SharedValue への代入はこの画面の正規のパターン */
/* eslint-disable react-hooks/refs -- ワークレット内での SharedValue 読み書きはこの画面の正規のパターン */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  ScrollView as GHScrollView,
} from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import {
  buildMovePayload,
  CalEvent,
  CalResponse,
} from '../lib/api';
import { calUpdate, queuedFlashText } from '../lib/calendarApi';
import { errorReason } from '../lib/errors';
import {
  ensureCalWeek,
  getCalData,
  refreshCalWeek,
  registerCalPending,
  replaceCalData,
  unregisterCalPending,
  useCalStore,
} from '../lib/calStore';
import {
  WEEK,
  addDays,
  daysBetween,
  fmtDateJa,
  fmtDateMd,
  fmtTime,
  isoFromMinutesAbs,
  minutesOf,
  mondayOf,
  nowMinutesJst,
  pad,
  parseYmd,
  todayJst,
} from '../lib/date';
import { GLIDE_EASING, GLIDE_MS, SHEET_SPRING } from '../lib/anim';
import { isLifeBlock } from '../lib/lifeBlocks';
import {
  effectiveHiddenNames,
  useHiddenCalendars,
  useShownCalendars,
} from '../lib/prefs';
import { hapticSelection } from '../lib/haptics';
import { C, FONT, glassBlur, glassShadow } from '../lib/theme';
import { applyLocal, useEventMutations } from '../lib/useEventMutations';
import type { EventSaveRequest } from '../lib/useEventMutations';
import { EventAddPopup, EventEditPopup } from './EventEditor';
import { GlassFill } from './GlassFill';
import {
  Btn,
  ChevronLeftIcon,
  ChevronRightIcon,
  Flash,
  PlusIcon,
  XIcon,
  useFlash,
} from './ui';

// 時間割グリッド寸法（Web 版 tt2 が正）:
// 30分マス = 45px（PXMIN 1.5）、ガター 52px。
// 列幅は Web と同じく (グリッド幅 - 52) / 7 で、グリッド幅には下限 780px
// （.tt2-inner の min-width）と上限 1148px（.ttfull の max-width 1180 - 余白 32）
// がある。スマホでは 780 基準の 104px 列 + 横スクロール、PC では列が広がる。
const MIN_INNER_W = 780;
const MAX_INNER_W = 1148;
const GUTTER = 52;
const PXMIN = 1.5;
const SLOT_H = 45;
const DAY_MIN = 24 * 60;
const GRID_H = DAY_MIN * PXMIN;
const HEADER_H = 50;
const EDGE = 18; // リサイズ判定の端ゾーン(px)

function evKey(ev: CalEvent): string {
  return ev.recId ? `${ev.href}|${ev.recId}` : ev.href;
}

function evOnDay(ev: CalEvent, ymd: string): boolean {
  const s = ev.start.slice(0, 10);
  const e = ev.end.slice(0, 10);
  if (ev.allDay) return s <= ymd && ymd < e;
  // Phase 9（項目10）: 日跨ぎの時間指定は「触れている日」すべてに出す
  // （開始日〜終了日前日 + 終了時刻が 0:00 を過ぎる終了日）。
  const endMin = minutesOf(ev.end);
  return (s <= ymd && ymd < e) || (ymd === e && endMin > 0);
}

export interface LayoutItem {
  ev: CalEvent;
  /** 開始分（0時起点） */
  s: number;
  /**
   * 実際の終了分（+30分クランプなし）。クラスタ境界・レーン割り当て・
   * 描画高さはすべてこちら基準。
   * Phase 28: クランプ後の終了でレーン判定すると、短い予定（例
   * 18:00–18:20）の直後に始まる予定が「重なっている」と誤判定され、
   * 長い予定が端のレーンに押し込まれて細切れに描かれていた（実機報告）。
   * Phase 28b: 描画高さも eReal 基準に統一し、+30分クランプは廃止した。
   * クランプで箱を伸ばすと短い予定が下の予定へ視覚的に重なってしまう
   * ため、短い予定は箱を実高さのままにし、中身（時刻行の省略など）で
   * 調整する。
   */
  eReal: number;
  lane: number;
  lanes: number;
}

/**
 * 1日分のレイアウト（分ベース）。
 * 同日予定は s = 開始分、eReal = 実際の終了分（Phase 28b でクランプ廃止）。
 * Phase 9（項目10）: 日跨ぎ予定は列の日ごとに区間を切り取る —
 * 開始日は s〜24:00、終了日は 0:00〜終了分、中日は全日。
 * （Phase 6 で入れた Web 式の「開始+30分クランプ」は、23:00〜翌1:00 の
 * ような予定を開始日に 30 分しか描かず、実データでは占有時間が大きく
 * 欠けていたため、列ごとの実区間表示に改めた。Web 版との意図的な差分。）
 * クラスタ境界は it.s >= clusterEnd（分ベース）で判定する。
 * Phase 28: クラスタ境界・レーン割り当ては eReal（実際の終了分）で
 * 判定する。
 * Phase 28b: 描画高さも eReal からそのまま計算する（drawH）。かつての
 * +30 分クランプは、短い予定の箱が下の予定へはみ出す視覚的な重なりの
 * 原因だったため廃止した。
 */
function layoutDay(evs: CalEvent[], ymd: string): LayoutItem[] {
  const items = evs
    .map((ev) => {
      const sd = ev.start.slice(0, 10);
      const ed = ev.end.slice(0, 10);
      const s = ymd === sd ? minutesOf(ev.start) : 0;
      const eRaw = ymd === ed ? minutesOf(ev.end) : DAY_MIN;
      const eReal = Math.min(DAY_MIN, Math.max(eRaw, s + 1));
      return { ev, s, eReal, lane: 0, lanes: 1 };
    })
    .sort((a, b) => a.s - b.s || a.eReal - b.eReal);
  const out: LayoutItem[] = [];
  let cluster: LayoutItem[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const laneEnds: number[] = [];
    for (const it of cluster) {
      let li = laneEnds.findIndex((end) => end <= it.s);
      if (li < 0) {
        laneEnds.push(it.eReal);
        li = laneEnds.length - 1;
      } else {
        laneEnds[li] = it.eReal;
      }
      it.lane = li;
    }
    for (const it of cluster) out.push({ ...it, lanes: laneEnds.length });
    cluster = [];
    clusterEnd = -1;
  };
  for (const it of items) {
    if (cluster.length && it.s >= clusterEnd) flush();
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.eReal);
  }
  if (cluster.length) flush();
  return out;
}

/**
 * Phase 28b: 描画上の高さ(px)。実区間そのまま — top の +3 と合わせて
 * 箱の下端は実終了の 3px 上に来るため、直後に始まる予定とは常に 6px の
 * 隙間で突き合う（木曜の部活→移動など従来の突き合いと同じ寸法）。
 * 下限 2px は 5 分未満の区間で高さが 0 以下になるのを防ぐだけのもので、
 * 実データの予定（最短でも 10 分台）では発動しない。
 */
function drawH(it: LayoutItem): number {
  return Math.max(2, (Math.min(it.eReal, DAY_MIN) - it.s) * PXMIN - 6);
}

type DropTarget = { day: string; ns: number; ne: number } | null;

/** Phase 14: 両スクローラの参照の束。EventBlock の Pan が
 * blocksExternalGesture で解決するのは ref.current.handlerTag のみ。 */
export interface ScrollRefs {
  v: React.RefObject<unknown>;
  h: React.RefObject<unknown>;
}

/** 編集モード（予定 OFF）では空きマスのタップ追加を無効化する */
const NOOP_SLOT = () => {};

export default function TimetableScreen({
  initialMonday,
  showEvents = true,
}: { initialMonday?: string; showEvents?: boolean } = {}) {
  const today = todayJst();
  // Phase 9（項目11）: 時間割内でも週移動できるよう monday を state 化
  const [monday, setMonday] = useState(
    () => initialMonday ?? mondayOf(todayJst())
  );
  // Phase 35: 週/月 切替。月表示は時間割の月ビュー（セルには生活ブロックを
  // 出さず、日タップで下からその日の全予定リストが出る）。monthAnchor は
  // 月モードに入るたびに表示週から決め、月移動でのみ変わる。
  const [viewMode, setViewMode] = useState<'week' | 'month'>('week');
  const [monthAnchor, setMonthAnchor] = useState<string | null>(null);
  // Phase 35: 日リスト（ボトムシート）で開いている日
  const [sheetDay, setSheetDay] = useState<string | null>(null);
  // Phase 35c: 月表示の横スワイプ用。monthTx = グリッドの横移動量（指追随と
  // 退場/入場アニメーション共用）、monthWSV = グリッド実幅（ワークレット
  // から読むため SharedValue にも持つ。JS 側は monthWRef を読む）。
  const monthTx = useSharedValue(0);
  const monthWSV = useSharedValue(0);
  const monthWRef = useRef(0);
  // スワイプ直後の時刻（セル Pressable が離し際にも発火する環境で、
  // スワイプを日タップと誤認しないためのガード。scrollGuard と同型）
  const monthSwipeAtRef = useRef(0);
  // Phase 11: 予定データは共有ストア（永続キャッシュ + 裏更新）から読む。
  // 開いた瞬間にキャッシュで描き、取得は裏で行う（ネットワーク待ちにしない）。
  const store = useCalStore();
  const cal = store.data;
  const err = store.err;
  const weekLoaded = store.loadedWeeks.includes(monday);
  const [overrides, setOverrides] = useState<Record<string, { start: string; end: string }>>({});
  const [toast, flash] = useFlash();
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget>(null);
  const [editEv, setEditEv] = useState<CalEvent | null>(null);
  const [addInit, setAddInit] = useState<{ startDT: string; endDT: string } | null>(null);
  const activeRef = useRef<string | null>(null);
  const handleActive = useCallback((k: string | null) => {
    activeRef.current = k;
    setActiveKey(k);
  }, []);
  // グリッド実幅から列幅を決める（Web の colW = (innerW - 52) / 7）
  const [gridW, setGridW] = useState(0);
  const innerW =
    gridW > 0
      ? Math.min(Math.max(gridW, MIN_INNER_W), MAX_INNER_W)
      : MIN_INNER_W;
  const dayW = (innerW - GUTTER) / 7;
  const sidePad = gridW > 0 ? Math.max(0, (gridW - innerW) / 2) : 0;
  const vScrollRef = useRef<React.ElementRef<typeof GHScrollView>>(null);
  const hScrollRef = useRef<React.ElementRef<typeof GHScrollView>>(null);
  const hHeadRef = useRef<React.ElementRef<typeof GHScrollView>>(null);
  // Phase 14: ブロックの Pan が「スクロールより優先されるのは長押し成立後
  // だけ」にするために、両スクローラのネイティブジェスチャへの参照を
  // EventBlock へ渡す（blocksExternalGesture の解決先。ref 自体は不変）。
  const scrollRefs = useMemo(
    () => ({ v: vScrollRef, h: hScrollRef }),
    []
  );
  const didInitScroll = useRef(false);

  // Phase 9（項目1）: スクロール状態ガード。素の RN ScrollView では、
  // スクロール開始で子 Pan のタッチストリームが奪われた際の
  // Move/Cancelled 配信がネイティブで保証されず、Phase 8 の自前タップ
  // 判定（tapOk）が生きたまま指離しで編集が開く経路が残っていた。
  // RNGH ScrollView に替えた上で、ドラッグ/慣性スクロール中と終了後
  // 250ms は「編集を開く全入口」（ブロックのタップ確定・空きマス・
  // 終日チップ）を JS 側フラグで一律に弾く。スクロールを伴わない
  // 純粋なタップではスクロールコールバック自体が発火しないため、
  // 通常のタップ編集は妨げられない。
  const scrollGuardRef = useRef({ active: false, lastEnd: 0 });
  const guardBegin = useCallback(() => {
    scrollGuardRef.current.active = true;
  }, []);
  const guardEnd = useCallback(() => {
    scrollGuardRef.current.active = false;
    scrollGuardRef.current.lastEnd = Date.now();
  }, []);
  const scrollGuarded = useCallback(() => {
    const g = scrollGuardRef.current;
    return g.active || Date.now() - g.lastEnd < 250;
  }, []);
  const openEdit = useCallback(
    (ev: CalEvent) => {
      if (scrollGuarded()) return;
      setEditEv(ev);
    },
    [scrollGuarded]
  );

  const sunday = addDays(monday, 6);

  // Phase 35: 月表示の対象月（グリッドは月曜始まり・常時6週=42日）。
  // 月モードへは switchToMonth が必ず monthAnchor を入れてから入るため、
  // ここでのフォールバックは月曜の月で足りる。
  const effMonth = monthAnchor ?? monday.slice(0, 7);
  const gridMonday = useMemo(() => mondayOf(`${effMonth}-01`), [effMonth]);
  const monthDays = useMemo(
    () => Array.from({ length: 42 }, (_, i) => addDays(gridMonday, i)),
    [gridMonday]
  );
  const monthLoaded = [0, 7, 14, 21, 28, 35].every((o) =>
    store.loadedWeeks.includes(addDays(gridMonday, o))
  );

  // 月グリッドの6週ぶんのデータを用意する（ensureCalWeek は前後週込みの
  // 3週間取得なので、2回の呼び出しで42日を覆える）
  useEffect(() => {
    if (viewMode !== 'month') return;
    ensureCalWeek(addDays(gridMonday, 7));
    ensureCalWeek(addDays(gridMonday, 28));
    // Phase 35c: スワイプ先になる前後の月のグリッド開始週も先読みして
    // おく（着地した瞬間にセルが空、という見え方を減らす。残りは月が
    // 切り替わった時点で上の2回が追いつく）
    const [y, m] = effMonth.split('-').map(Number);
    const prevD = new Date(y, m - 2, 1);
    const nextD = new Date(y, m, 1);
    const ymOf = (d: Date) =>
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    ensureCalWeek(mondayOf(`${ymOf(prevD)}-01`));
    ensureCalWeek(mondayOf(`${ymOf(nextD)}-01`));
  }, [viewMode, gridMonday, effMonth]);

  // 週移動（項目11）: 表示週を差し替え、初期スクロールと楽観上書きをリセット
  const shiftWeek = useCallback(
    (n: number) => {
      didInitScroll.current = false;
      setOverrides({});
      setDrop(null);
      handleActive(null);
      setMonday((m) => addDays(m, n * 7));
    },
    [handleActive]
  );
  const goThisWeek = useCallback(() => {
    const m = mondayOf(todayJst());
    if (m === monday) return;
    didInitScroll.current = false;
    setOverrides({});
    setDrop(null);
    handleActive(null);
    setMonday(m);
  }, [monday, handleActive]);

  // 表示週が変わったら、その週のデータを用意する（ストア側でキャッシュ
  // 即表示 + 裏更新。前後週は先読みされるので週移動はほぼ即時）。
  useEffect(() => {
    ensureCalWeek(monday);
  }, [monday]);

  // 編集後の整合用: 表示週だけを取り直す（ミューテーション等の load 互換）
  const mondayRef = useRef(monday);
  mondayRef.current = monday;
  const load = useCallback(() => {
    refreshCalWeek(mondayRef.current);
  }, []);
  // useEventMutations の setCal 互換（スナップショット差し替え → ストアへ）
  const setCal = useCallback(
    (v: React.SetStateAction<CalResponse | null>) => {
      const next =
        typeof v === 'function'
          ? (v as (p: CalResponse | null) => CalResponse | null)(cal)
          : v;
      if (next) replaceCalData(next);
    },
    [cal]
  );

  // サーバーの値が楽観上書きと一致したら上書きを自動解除する
  // （従来は load() 内で行っていたものを、ストア更新への追随に移設）
  useEffect(() => {
    if (!cal) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOverrides((prev) => {
      const keys = Object.keys(prev);
      if (!keys.length) return prev;
      const next = { ...prev };
      let changed = false;
      for (const ev of cal.events) {
        const o = next[evKey(ev)];
        if (
          o &&
          o.start.slice(0, 16) === ev.start.slice(0, 16) &&
          o.end.slice(0, 16) === ev.end.slice(0, 16)
        ) {
          delete next[evKey(ev)];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [cal]);

  useEffect(() => {
    if (!cal || didInitScroll.current) return;
    didInitScroll.current = true;
    const nowMin = nowMinutesJst();
    requestAnimationFrame(() => {
      vScrollRef.current?.scrollTo({ y: Math.max(0, nowMin * PXMIN - 90), animated: false });
      if (monday <= today && today <= sunday) {
        const x = Math.max(0, daysBetween(monday, today) * dayW - 2);
        hScrollRef.current?.scrollTo({ x, animated: false });
        hHeadRef.current?.scrollTo({ x, animated: false });
      } else {
        // Phase 11: 今週以外の週では横スクロールを先頭（月曜）へ戻す。
        // 従来は前週の表示位置が残り、週の途中から開いて見えていた。
        hScrollRef.current?.scrollTo({ x: 0, animated: false });
        hHeadRef.current?.scrollTo({ x: 0, animated: false });
      }
    });
  }, [cal, monday, sunday, today, dayW]);

  // Phase 13（項目D）+ Phase 21: 実効的に非表示なカレンダーの予定は
  // 時間割にも出さない（共有カレンダーは既定で非表示、設定の上書きが優先）
  const hiddenOverrides = useHiddenCalendars();
  const shownOverrides = useShownCalendars();
  const hiddenCals = useMemo(
    () => effectiveHiddenNames(cal?.calendars || [], hiddenOverrides, shownOverrides),
    [cal, hiddenOverrides, shownOverrides]
  );
  const effEvents = useMemo(() => {
    if (!cal) return [];
    return cal.events
      .filter((ev) => !hiddenCals.includes(ev.calendar))
      .map((ev) => {
        const o = overrides[evKey(ev)];
        return o ? { ...ev, start: o.start, end: o.end } : ev;
      });
  }, [cal, overrides, hiddenCals]);

  const commitMove = useCallback(
    async (ev: CalEvent, ns: string, ne: string) => {
      const key = evKey(ev);
      setOverrides((p) => ({ ...p, [key]: { start: ns, end: ne } }));
      // Phase 12: overrides はグリッド表示だけの保護で、ストア本体は
      // 保存後の整合取得（サーバー未反映）で巻き戻っていた。エディタ
      // 保存と同じく、ストア本体へも楽観書き込みし台帳に登録する。
      const moved: CalEvent = { ...ev, start: ns, end: ne };
      const req: EventSaveRequest = {
        kind: 'edit',
        ev,
        local: [moved],
        scope: ev.recurring ? 'occurrence' : 'single',
        msg: '',
      };
      const snapshot = getCalData();
      let nextEvents: CalEvent[] | undefined;
      if (snapshot) {
        nextEvents = applyLocal(snapshot.events, req);
        replaceCalData({ ...snapshot, events: nextEvents });
      }
      const pendingId = registerCalPending(req, nextEvents);
      try {
        const outcome = await calUpdate(buildMovePayload(ev, ns, ne), {
          ev,
          localEvents: [moved],
        });
        if (outcome.status === 'queued') {
          // Phase 44: 未送信。楽観表示と台帳を維持する
          flash(queuedFlashText(outcome));
          return;
        }
        flash('予定を移動しました');
        load();
        setTimeout(load, 3000);
        setTimeout(load, 10000);
      } catch (e) {
        unregisterCalPending(pendingId);
        if (snapshot) replaceCalData(snapshot);
        setOverrides((p) => {
          const n = { ...p };
          delete n[key];
          return n;
        });
        flash('移動に失敗しました' + errorReason(e));
      }
    },
    [flash, load]
  );

  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(monday, i)),
    [monday]
  );

  // 通常予定のレイアウト（生活ブロックはレーン計算に入れない: 背景として別描画）。
  // 「予定を表示」OFF のときは通常予定を描かない（生活ブロック編集モード）。
  const layoutByDay = useMemo(() => {
    const map = new Map<string, LayoutItem[]>();
    for (const ymd of days) {
      const timed = showEvents
        ? effEvents.filter(
            (ev) => !ev.allDay && evOnDay(ev, ymd) && !isLifeBlock(ev)
          )
        : [];
      map.set(ymd, layoutDay(timed, ymd));
    }
    return map;
  }, [days, effEvents, showEvents]);

  // 生活ブロックは常時表示（Phase 8）。編集モードでは EventBlock として
  // 触れるよう、通常予定と同じ layoutDay でレイアウトする（背景表示時は
  // レーンを使わず全幅で描く）。
  const lifeByDay = useMemo(() => {
    const map = new Map<string, LayoutItem[]>();
    for (const ymd of days) {
      const timed = effEvents.filter(
        (ev) => !ev.allDay && evOnDay(ev, ymd) && isLifeBlock(ev)
      );
      map.set(ymd, layoutDay(timed, ymd));
    }
    return map;
  }, [days, effEvents]);

  // 終日帯の高さ（Web の .tt2-allday は中身で伸びる。最大チップ数で決める）。
  // 生活ブロックは常時表示なので常に対象。通常予定 OFF のときは通常チップを数えない。
  const allDayH = useMemo(() => {
    let max = 0;
    for (const ymd of days) {
      const n = effEvents.filter(
        (ev) =>
          ev.allDay &&
          evOnDay(ev, ymd) &&
          (showEvents || isLifeBlock(ev))
      ).length;
      if (n > max) max = n;
    }
    return Math.max(30, 8 + max * 19 + Math.max(0, max - 1) * 3);
  }, [days, effEvents, showEvents]);

  const nowMin = nowMinutesJst();
  const isThisWeek = monday <= today && today <= sunday;

  // Phase 35: 月モードへの入場と月移動。入場時は表示週から初期月を決める
  // （今日を含む週なら今日の月、そうでなければ月曜の月 — addFromButton と
  // 同じ isThisWeek 基準）。
  // 注意: 「今日を含むか」をここで文字列比較の三項式として直書きしたり、
  // 派生値の式中に today.slice / 専用ヘルパー呼び出しを置くと、React
  // Compiler がコンポーネント全体の最適化を諦め、既存の手動メモ化が
  // 壊れて lint（preserve-manual-memoization）が全面エラーになる
  // （Phase 35 で実測）。isThisWeek 経由の形を崩さないこと。
  const switchToMonth = useCallback(() => {
    setMonthAnchor(isThisWeek ? today.slice(0, 7) : monday.slice(0, 7));
    setViewMode('month');
  }, [isThisWeek, today, monday]);
  const shiftMonth = useCallback(
    (n: number) => {
      const [y, m] = effMonth.split('-').map(Number);
      const d = new Date(y, m - 1 + n, 1);
      setMonthAnchor(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
    },
    [effMonth]
  );
  const goThisMonth = useCallback(() => {
    setMonthAnchor(today.slice(0, 7));
  }, [today]);

  // Phase 35c: 横スワイプの確定処理。退場アニメーションの完了後に JS 側で
  // 呼ばれ、月を差し替えて新しい月を進入側（dir>0=右、dir<0=左）から
  // 滑り込ませる。退場位置と進入位置はどちらも画面外なので、差し替えの
  // 前後で別の月が一瞬見えることはない。
  const monthBusySV = useSharedValue(0);
  const commitMonthSwipe = useCallback(
    (dir: number) => {
      monthSwipeAtRef.current = Date.now();
      shiftMonth(dir);
      const w = monthWRef.current > 0 ? monthWRef.current : 360;
      monthTx.value = dir * w;
      monthTx.value = withTiming(
        0,
        { duration: 220, easing: GLIDE_EASING },
        () => {
          monthBusySV.value = 0;
        }
      );
    },
    [shiftMonth, monthTx, monthBusySV]
  );
  // スワイプが実際に動いたことを JS 側へ記録する（runOnJS 先）
  const noteMonthSwipe = useCallback(() => {
    monthSwipeAtRef.current = Date.now();
  }, []);
  // Phase 35c: 月グリッドの横スワイプ。横意図が明確なときだけ有効化し
  // （activeOffsetX 28px / failOffsetY 14px）、タップや縦方向の動きは
  // 奪わない。指に 1:1 追随し、離した位置・速度で確定したら退場 →
  // commitMonthSwipe で入場、という二段スライドで「しゅっと」動かす。
  const monthSwipe = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-28, 28])
        .failOffsetY([-14, 14])
        .onUpdate((e) => {
          if (monthBusySV.value === 1) return;
          monthTx.value = e.translationX;
        })
        .onEnd((e) => {
          if (monthBusySV.value === 1) return;
          if (Math.abs(e.translationX) > 28) {
            runOnJS(noteMonthSwipe)();
          }
          const w = monthWSV.value > 0 ? monthWSV.value : 360;
          if (e.translationX <= -64 || e.velocityX <= -500) {
            monthBusySV.value = 1;
            monthTx.value = withTiming(
              -w,
              { duration: 150, easing: GLIDE_EASING },
              (fin) => {
                if (fin) runOnJS(commitMonthSwipe)(1);
              }
            );
          } else if (e.translationX >= 64 || e.velocityX >= 500) {
            monthBusySV.value = 1;
            monthTx.value = withTiming(
              w,
              { duration: 150, easing: GLIDE_EASING },
              (fin) => {
                if (fin) runOnJS(commitMonthSwipe)(-1);
              }
            );
          } else {
            monthTx.value = withSpring(0, SHEET_SPRING);
          }
        })
        .onFinalize(() => {
          // 確定アニメーション中以外でジェスチャが中断されたら元に戻す
          if (monthBusySV.value === 0 && monthTx.value !== 0) {
            monthTx.value = withSpring(0, SHEET_SPRING);
          }
        }),
    [monthTx, monthWSV, monthBusySV, commitMonthSwipe, noteMonthSwipe]
  );
  const monthSlideStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: monthTx.value }],
  }));
  // Phase 35c: スワイプ直後のセルタップ誤発を弾く（noteMonthSwipe /
  // commitMonthSwipe が時刻を刻む。しきい値は scrollGuard と同じ 300ms 級）
  const pickMonthDay = useCallback((ymd: string) => {
    if (Date.now() - monthSwipeAtRef.current < 300) return;
    setSheetDay(ymd);
  }, []);

  // Phase 35: 月セルのラベル帯は生活ブロック（計画カレンダー）を出さない。
  // 編集モード（予定 OFF）では週表示と同様に通常予定自体を出さない。
  const monthCellEvents = useMemo(() => {
    const map = new Map<string, CalEvent[]>();
    for (const ymd of monthDays) {
      map.set(
        ymd,
        showEvents
          ? effEvents.filter((ev) => !isLifeBlock(ev) && evOnDay(ev, ymd))
          : []
      );
    }
    return map;
  }, [monthDays, effEvents, showEvents]);

  // Phase 35: ボトムシートの日リストは生活ブロックを含むその日の全予定
  // （セルと違い、ここには計画の予定も出す）。並びは終日→開始時刻順。
  const sheetEventsForDay = useCallback(
    (ymd: string): CalEvent[] =>
      effEvents
        .filter((ev) => evOnDay(ev, ymd))
        .sort((a, b) =>
          a.allDay === b.allDay
            ? a.start < b.start
              ? -1
              : a.start > b.start
                ? 1
                : 0
            : a.allDay
              ? -1
              : 1
        ),
    [effEvents]
  );
  const calendars = cal?.calendars || [];

  const onEditDone = useCallback(
    (m: string) => {
      setEditEv(null);
      setAddInit(null);
      flash(m);
      load();
      setTimeout(load, 3000);
    },
    [flash, load]
  );

  const { handleSaveRequest } = useEventMutations({ cal, setCal, load, flash });
  const onRequestSave = useCallback(
    (req: EventSaveRequest) => {
      setEditEv(null);
      setAddInit(null);
      handleSaveRequest(req);
    },
    [handleSaveRequest]
  );

  // 空きマスのタップで追加（Web の slotClick と同じ: 30分マスの先頭時刻で開く）
  const slotPress = useCallback(
    (ymd: string, y: number) => {
      if (activeRef.current) return; // ドラッグ中の誤発防止
      if (scrollGuarded()) return; // スクロール由来のタッチでは開かない（項目1）
      const min = Math.floor(y / SLOT_H) * 30;
      if (min < 0 || min >= DAY_MIN) return;
      const p = (x: number) => String(x).padStart(2, '0');
      const hhmm = `${p(Math.floor(min / 60))}:${p(min % 60)}`;
      const endMin = Math.min(DAY_MIN, min + 60);
      const ehhmm = `${p(Math.floor(endMin / 60))}:${p(endMin % 60)}`;
      setAddInit({ startDT: `${ymd}T${hhmm}`, endDT: `${ymd}T${ehhmm}` });
    },
    [scrollGuarded]
  );

  // Phase 21: 週ナビ右端の「＋」ボタンから追加。日付は表示週に今日が
  // 含まれれば今日、無ければ週の初日（月曜）。時刻は現在時刻を次の
  // 30分枠へ切り上げ、長さは空きマスタップと同じ 60 分。深夜に枠が
  // 日を跨ぐ場合は isoFromMinutesAbs が翌日へ繰り上げる。
  const addFromButton = useCallback(() => {
    const day = isThisWeek ? today : monday;
    const startMin = Math.floor(nowMinutesJst() / 30) * 30 + 30;
    setAddInit({
      startDT: isoFromMinutesAbs(day, startMin),
      endDT: isoFromMinutesAbs(day, startMin + 60),
    });
  }, [isThisWeek, today, monday]);

  return (
    <View
      style={{
        flex: 1,
        // Phase 8: 時間割は別ページとして不透明（アプリの地色）
        backgroundColor: C.bg,
        paddingLeft: sidePad,
        paddingRight: sidePad,
      }}
      onLayout={(e) => setGridW(e.nativeEvent.layout.width)}
    >
      {!cal ? (
        err ? (
          <View style={styles.center}>
            <Text style={styles.errText}>{err}</Text>
            <Btn label="再読み込み" onPress={load} style={{ paddingHorizontal: 28 }} />
          </View>
        ) : (
          <View style={styles.center}>
            <ActivityIndicator color={C.blue} size="large" />
          </View>
        )
      ) : (
        <>
          {/* 週移動（Phase 9 項目11: ユーザー明示指示で時間割内に追加）
              Phase 35: 左端に週/月 切替を追加し、月モードでは同じバーを
              月移動（‹ › + 今月）として使う */}
          <View style={styles.weekNav}>
            <View style={styles.segWrap}>
              <Pressable
                testID="tt-seg-week"
                style={[styles.segBtn, viewMode === 'week' && styles.segBtnOn]}
                onPress={() => setViewMode('week')}
                accessibilityLabel="週表示"
                hitSlop={4}
              >
                <Text
                  style={[
                    styles.segText,
                    viewMode === 'week' && styles.segTextOn,
                  ]}
                >
                  週
                </Text>
              </Pressable>
              <Pressable
                testID="tt-seg-month"
                style={[styles.segBtn, viewMode === 'month' && styles.segBtnOn]}
                onPress={switchToMonth}
                accessibilityLabel="月表示"
                hitSlop={4}
              >
                <Text
                  style={[
                    styles.segText,
                    viewMode === 'month' && styles.segTextOn,
                  ]}
                >
                  月
                </Text>
              </Pressable>
            </View>
            <Pressable
              style={styles.weekNavBtn}
              onPress={() =>
                viewMode === 'week' ? shiftWeek(-1) : shiftMonth(-1)
              }
              accessibilityLabel={viewMode === 'week' ? '前の週' : '前の月'}
              hitSlop={6}
            >
              <ChevronLeftIcon size={16} />
            </Pressable>
            <Text style={styles.weekNavLabel}>
              {viewMode === 'week'
                ? `${fmtDateMd(monday)} – ${fmtDateMd(sunday)}`
                : `${Number(effMonth.slice(0, 4))}年${Number(effMonth.slice(5, 7))}月`}
            </Text>
            {/* Phase 11: 表示週がまだ取得できていない間だけ小さく知らせる
                （キャッシュ済みの週では出ない）。Phase 35: 月も同じ */}
            {(viewMode === 'week' ? !weekLoaded : !monthLoaded) && (
              <ActivityIndicator color={C.faint} size="small" />
            )}
            <Pressable
              style={styles.weekNavBtn}
              onPress={() =>
                viewMode === 'week' ? shiftWeek(1) : shiftMonth(1)
              }
              accessibilityLabel={viewMode === 'week' ? '次の週' : '次の月'}
              hitSlop={6}
            >
              <ChevronRightIcon size={16} />
            </Pressable>
            {viewMode === 'week' ? (
              <Pressable
                style={[
                  styles.weekTodayBtn,
                  monday === mondayOf(today) && styles.weekTodayBtnOff,
                ]}
                onPress={goThisWeek}
                disabled={monday === mondayOf(today)}
                hitSlop={6}
              >
                <Text
                  style={[
                    styles.weekTodayText,
                    monday === mondayOf(today) && { color: C.faint },
                  ]}
                >
                  今週
                </Text>
              </Pressable>
            ) : (
              <Pressable
                style={[
                  styles.weekTodayBtn,
                  effMonth === today.slice(0, 7) && styles.weekTodayBtnOff,
                ]}
                onPress={goThisMonth}
                disabled={effMonth === today.slice(0, 7)}
                hitSlop={6}
              >
                <Text
                  style={[
                    styles.weekTodayText,
                    effMonth === today.slice(0, 7) && { color: C.faint },
                  ]}
                >
                  今月
                </Text>
              </Pressable>
            )}
            {/* Phase 21: 「＋」で予定追加（デフォルトは addFromButton）。
                Phase 35: 月モードでは週基準のデフォルトが合わないため出さない */}
            {viewMode === 'week' && (
              <Pressable
                testID="tt-add-btn"
                style={styles.weekAddBtn}
                onPress={addFromButton}
                accessibilityLabel="予定を追加"
                hitSlop={6}
              >
                <PlusIcon color={C.ink} size={16} />
              </Pressable>
            )}
          </View>

          {viewMode === 'week' ? (
            <>
          {/* 固定ヘッダー（日付＋終日帯） */}
          <View style={{ flexDirection: 'row', zIndex: 30 }}>
            <View style={[styles.gutterHead, { height: HEADER_H + allDayH }]}>
              <View style={{ height: HEADER_H }} />
              <View style={styles.allDayGutter}>
                <Text style={styles.allDayGutterText}>終日</Text>
              </View>
            </View>
            <GHScrollView
              ref={hHeadRef}
              horizontal
              scrollEnabled={false}
              showsHorizontalScrollIndicator={false}
              style={{ flex: 1, backgroundColor: 'rgba(244,247,250,0.86)' }}
            >
              <View style={{ width: dayW * 7 }}>
                <View style={{ flexDirection: 'row', height: HEADER_H, paddingBottom: 6 }}>
                  {days.map((ymd) => {
                    const d = parseYmd(ymd);
                    const dow = d.getDay();
                    const isToday = ymd === today;
                    return (
                      <View key={ymd} style={[styles.dayHead, { width: dayW }]}>
                        <Text
                          style={[
                            styles.dowText,
                            dow === 0 && { color: C.red },
                            dow === 6 && { color: C.blue },
                          ]}
                        >
                          {WEEK[dow]}
                        </Text>
                        <View style={[styles.dateCircle, isToday && styles.dateCircleToday]}>
                          <Text
                            style={[
                              styles.dateText,
                              isToday && { color: '#fff' },
                              !isToday && dow === 0 && { color: C.red },
                              !isToday && dow === 6 && { color: C.blue },
                            ]}
                          >
                            {d.getDate()}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
                <View
                  style={{
                    flexDirection: 'row',
                    height: allDayH,
                    borderTopWidth: 1,
                    borderTopColor: C.hair,
                    borderBottomWidth: 1,
                    borderBottomColor: C.hair,
                    paddingVertical: 4,
                  }}
                >
                  {days.map((ymd) => (
                    <View key={ymd} style={[styles.allDayCell, { width: dayW }]}>
                      {effEvents
                        .filter((ev) => ev.allDay && evOnDay(ev, ymd))
                        .filter((ev) => showEvents || isLifeBlock(ev))
                        .map((ev) =>
                          isLifeBlock(ev) ? (
                            // 生活ブロック: 通常時は表示のみ。編集モード
                            // （予定 OFF）ではタップで編集を開ける
                            <Text
                              key={evKey(ev)}
                              style={[styles.allDayChip, styles.allDayChipLife]}
                              numberOfLines={1}
                              onPress={
                                showEvents ? undefined : () => openEdit(ev)
                              }
                            >
                              {ev.title}
                            </Text>
                          ) : (
                            <Text
                              key={evKey(ev)}
                              style={[
                                styles.allDayChip,
                                {
                                  backgroundColor: tintOf(ev.color, 0.24),
                                  borderColor: tintOf(ev.color, 0.5),
                                },
                              ]}
                              numberOfLines={1}
                              onPress={() => openEdit(ev)}
                            >
                              {ev.title}
                            </Text>
                          )
                        )}
                    </View>
                  ))}
                </View>
              </View>
            </GHScrollView>
          </View>

          {/* 本体グリッド（縦スクロール） */}
          <GHScrollView
            ref={vScrollRef}
            style={{ flex: 1 }}
            onScrollBeginDrag={guardBegin}
            onMomentumScrollBegin={guardBegin}
            onScrollEndDrag={guardEnd}
            onMomentumScrollEnd={guardEnd}
          >
            <View style={{ flexDirection: 'row' }}>
              {/* 時刻ガター */}
              <View style={styles.gutterBody}>
                <View style={{ height: GRID_H, position: 'relative' }}>
                  {Array.from({ length: 24 }, (_, h) => (
                    <Text key={h} style={[styles.timeLabel, { top: h * 60 * PXMIN - 7 }]}>
                      {h}:00
                    </Text>
                  ))}
                </View>
              </View>

              {/* 日列（横スクロール） */}
              <GHScrollView
                ref={hScrollRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ flex: 1 }}
                onScrollBeginDrag={guardBegin}
                onMomentumScrollBegin={guardBegin}
                onScrollEndDrag={guardEnd}
                onMomentumScrollEnd={guardEnd}
                onScroll={(e) => {
                  hHeadRef.current?.scrollTo({
                    x: e.nativeEvent.contentOffset.x,
                    animated: false,
                  });
                }}
                scrollEventThrottle={16}
              >
                <View style={{ width: dayW * 7 }}>
                  <View style={{ height: GRID_H, flexDirection: 'row' }}>
                    {days.map((ymd, dayIndex) => (
                      <DayColumn
                        key={ymd}
                        ymd={ymd}
                        dayIndex={dayIndex}
                        dayW={dayW}
                        isToday={ymd === today}
                        showNow={isThisWeek}
                        nowMin={nowMin}
                        items={layoutByDay.get(ymd) || []}
                        lifeItems={lifeByDay.get(ymd) || []}
                        lifeInteractive={!showEvents}
                        drop={drop && drop.day === ymd ? drop : null}
                        raised={
                          !!activeKey &&
                          [
                            ...(layoutByDay.get(ymd) || []),
                            ...(lifeByDay.get(ymd) || []),
                          ].some((it) => evKey(it.ev) === activeKey)
                        }
                        onSlotPress={showEvents ? slotPress : NOOP_SLOT}
                        onCommit={commitMove}
                        onActiveChange={handleActive}
                        onDragTarget={setDrop}
                        onEdit={openEdit}
                        scrollGuardRef={scrollGuardRef}
                        scrollRefs={scrollRefs}
                      />
                    ))}
                  </View>
                </View>
              </GHScrollView>
            </View>
          </GHScrollView>
            </>
          ) : (
            // Phase 35c: 月グリッドは横スワイプで前後の月へ滑る。
            // はみ出しをクリップする外枠の中で、グリッド全体を
            // translateX で動かす（GestureDetector は月モード専用）。
            <View style={{ flex: 1, overflow: 'hidden' }}>
              <GestureDetector gesture={monthSwipe}>
                <Animated.View
                  style={[{ flex: 1 }, monthSlideStyle]}
                  onLayout={(e) => {
                    monthWRef.current = e.nativeEvent.layout.width;
                    monthWSV.value = e.nativeEvent.layout.width;
                  }}
                >
                  <TtMonthGrid
                    days={monthDays}
                    month={effMonth}
                    today={today}
                    eventsByDay={monthCellEvents}
                    onPickDay={pickMonthDay}
                  />
                </Animated.View>
              </GestureDetector>
            </View>
          )}
        </>
      )}

      <TtDaySheet
        day={sheetDay}
        eventsForDay={sheetEventsForDay}
        onClose={() => setSheetDay(null)}
        onEdit={openEdit}
        guardBegin={guardBegin}
        guardEnd={guardEnd}
      />
      <EventAddPopup
        visible={!!addInit}
        calendars={calendars}
        today={today}
        init={addInit || undefined}
        onClose={() => setAddInit(null)}
        onDone={onEditDone}
        onRequestSave={onRequestSave}
      />
      <EventEditPopup
        ev={editEv}
        calendars={calendars}
        onClose={() => setEditEv(null)}
        onDone={onEditDone}
        onRequestSave={onRequestSave}
      />

      <Flash toast={toast} />
    </View>
  );
}

/* ---------- Phase 35: 月グリッド（月曜始まり・常時6週） ----------
 * セルには生活ブロック（計画カレンダー）を出さず、通常予定だけを
 * 示す（fields の MonthGrid と同じ見た目言語: 曜日見出しは
 * 月〜日、土=青・日=赤、他月は減衰、今日は charcoal 塗りの丸）。
 * 日タップでボトムシート（TtDaySheet）が開く。
 * Phase 35b: セル内は色バーではなく、予定名入りの小さいラベル帯
 * （予定色の淡い背景 + 予定色の文字 9px・1行・末尾省略）に変更。 */

/** 予定色（#RRGGBB / #RRGGBBAA）を 6 桁 hex に正規化（失敗時は C.blue） */
function hexOf(color: string | undefined): string {
  const m = /^#([0-9a-fA-F]{6})/.exec((color || '').trim());
  return m ? `#${m[1]}` : C.blue;
}

/** 予定色の淡い背景色（rgba 文字列） */
function tintOf(color: string | undefined, alpha: number): string {
  const hex = hexOf(color);
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
function TtMonthGrid({
  days,
  month,
  today,
  eventsByDay,
  onPickDay,
}: {
  days: string[];
  month: string;
  today: string;
  eventsByDay: Map<string, CalEvent[]>;
  onPickDay: (ymd: string) => void;
}) {
  return (
    <View style={{ flex: 1 }}>
      <View style={styles.mWdRow}>
        {['月', '火', '水', '木', '金', '土', '日'].map((w, i) => (
          <Text
            key={w}
            style={[
              styles.mWdText,
              i === 5 && { color: C.blue },
              i === 6 && { color: C.red },
            ]}
          >
            {w}
          </Text>
        ))}
      </View>
      {Array.from({ length: 6 }, (_, r) => (
        <View key={r} style={[styles.mRow, r === 0 && { borderTopWidth: 0 }]}>
          {days.slice(r * 7, r * 7 + 7).map((ymd) => {
            const d = parseYmd(ymd);
            const dow = d.getDay();
            const out = ymd.slice(0, 7) !== month;
            const isToday = ymd === today;
            const evs = eventsByDay.get(ymd) || [];
            return (
              <Pressable
                key={ymd}
                testID={`tt-cell-${ymd}`}
                style={[styles.mCell, out && { opacity: 0.32 }]}
                onPress={() => onPickDay(ymd)}
                accessibilityLabel={`${d.getMonth() + 1}月${d.getDate()}日の予定`}
              >
                <View style={[styles.mNum, isToday && styles.mNumToday]}>
                  <Text
                    style={[
                      styles.mNumText,
                      !isToday && dow === 0 && { color: C.red },
                      !isToday && dow === 6 && { color: C.blue },
                      isToday && { color: '#fff' },
                    ]}
                  >
                    {d.getDate()}
                  </Text>
                </View>
                <View style={styles.mBars}>
                  {evs.slice(0, 3).map((ev, i) => (
                    <View
                      key={`${ev.href}|${ev.recId ?? ''}|${i}`}
                      testID={`tt-bar-${ymd}`}
                      style={[
                        styles.mStrip,
                        {
                          backgroundColor: tintOf(ev.color, 0.3),
                          borderLeftWidth: 2.5,
                          borderLeftColor: hexOf(ev.color),
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={[styles.mStripText, { color: hexOf(ev.color) }]}
                      >
                        {ev.title}
                      </Text>
                    </View>
                  ))}
                </View>
                {evs.length > 3 && (
                  <Text style={styles.mMore}>+{evs.length - 3}</Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/* ---------- Phase 35: 日リストのボトムシート ----------
 * セルと違い、その日の全予定（生活ブロックを含む）をカレンダータブの
 * 週リストと同じ行形式で出す。行タップで既存の予定エディタが開く
 * （エディタは Modal なので、シートはツリー内のオーバーレイとして
 * 実装し、エディタを閉じてもシートが残るようにする）。
 * 退場アニメーションのため、閉じた後も最後の日を保持して描く。 */
function TtDaySheet({
  day,
  eventsForDay,
  onClose,
  onEdit,
  guardBegin,
  guardEnd,
}: {
  day: string | null;
  eventsForDay: (ymd: string) => CalEvent[];
  onClose: () => void;
  onEdit: (ev: CalEvent) => void;
  guardBegin: () => void;
  guardEnd: () => void;
}) {
  const [shownDay, setShownDay] = useState<string | null>(null);
  const anim = useSharedValue(0);
  useEffect(() => {
    if (day) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShownDay(day);
      anim.value = withSpring(1, SHEET_SPRING);
    } else {
      anim.value = withSpring(0, SHEET_SPRING);
      const t = setTimeout(() => setShownDay(null), 340);
      return () => clearTimeout(t);
    }
  }, [day, anim]);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: anim.value }));
  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - anim.value) * 560 }],
  }));
  if (!shownDay) return null;
  const evs = eventsForDay(shownDay);
  const isToday = shownDay === todayJst();
  return (
    <View style={styles.sheetRoot} pointerEvents={day ? 'auto' : 'none'}>
      <Animated.View style={[styles.sheetBackdrop, backdropStyle]}>
        <Pressable
          style={{ flex: 1 }}
          onPress={onClose}
          accessibilityLabel="日リストを閉じる"
        />
      </Animated.View>
      <Animated.View style={[styles.sheetPanel, panelStyle]} testID="tt-day-sheet">
        <GlassFill radius={26} />
        <View style={styles.sheetHandle} />
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle}>{fmtDateJa(shownDay)}</Text>
          {isToday && (
            <View style={styles.sheetTodayBadge}>
              <Text style={styles.sheetTodayBadgeText}>今日</Text>
            </View>
          )}
          <Pressable
            style={styles.sheetCloseBtn}
            onPress={onClose}
            hitSlop={6}
            accessibilityLabel="閉じる"
          >
            <XIcon size={14} strokeWidth={2.2} />
          </Pressable>
        </View>
        <GHScrollView
          style={{ flexGrow: 0 }}
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={guardBegin}
          onMomentumScrollBegin={guardBegin}
          onScrollEndDrag={guardEnd}
          onMomentumScrollEnd={guardEnd}
        >
          {evs.length === 0 ? (
            <Text style={styles.sheetNone}>予定なし</Text>
          ) : (
            evs.map((ev) => {
              const life = isLifeBlock(ev);
              return (
                <Pressable
                  key={evKey(ev)}
                  style={styles.sheetRow}
                  onPress={() => onEdit(ev)}
                >
                  <Text
                    style={[styles.sheetTime, life && styles.sheetTimeLife]}
                  >
                    {ev.allDay
                      ? '終日'
                      : `${fmtTime(ev.start)}–${fmtTime(ev.end)}`}
                  </Text>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text
                      style={[
                        styles.sheetEvTitle,
                        life && styles.sheetEvTitleLife,
                      ]}
                    >
                      {ev.title}
                    </Text>
                    <Text
                      style={[styles.sheetEvCal, life && styles.sheetEvCalLife]}
                    >
                      {ev.calendar}
                    </Text>
                  </View>
                </Pressable>
              );
            })
          )}
          <View style={{ height: 6 }} />
        </GHScrollView>
      </Animated.View>
    </View>
  );
}

/* ---------- 日列（memo 化: ドラッグ中の setDrop では関係する列だけ再描画） ---------- */
const DayColumn = React.memo(function DayColumn({
  ymd,
  dayIndex,
  dayW,
  isToday,
  showNow,
  nowMin,
  items,
  lifeItems,
  lifeInteractive,
  drop,
  raised,
  onSlotPress,
  onCommit,
  onActiveChange,
  onDragTarget,
  onEdit,
  scrollGuardRef,
  scrollRefs,
}: {
  ymd: string;
  dayIndex: number;
  dayW: number;
  isToday: boolean;
  showNow: boolean;
  nowMin: number;
  items: LayoutItem[];
  lifeItems: LayoutItem[];
  /** 編集モード（予定 OFF）: 生活ブロックを EventBlock として触れるようにする */
  lifeInteractive: boolean;
  drop: DropTarget;
  raised: boolean;
  onSlotPress: (ymd: string, y: number) => void;
  onCommit: (ev: CalEvent, ns: string, ne: string) => void;
  onActiveChange: (key: string | null) => void;
  onDragTarget: (t: DropTarget) => void;
  scrollGuardRef?: { current: { active: boolean; lastEnd: number } };
  /** Phase 14: 両スクローラの参照（EventBlock の競合解決用） */
  scrollRefs?: ScrollRefs;
  onEdit: (ev: CalEvent) => void;
}) {
  // Phase 13（項目E）: 空きマスのタップは、素の View の onTouchEnd では
  // 実機でも Web でも発火しなかった（当たり判定レイヤーにタッチは届くが
  // レスポンダ系の onTouchEnd が GH ScrollView 配下で成立しない）。
  // ブロックと同じ RNGH ジェスチャ系（Tap）に載せ替える。スクロールで
  // 動き出したら ScrollView 側のハンドラが Tap をキャンセルし、残りは
  // slotPress 内のスクロールガードが弾く。
  const slotTap = useMemo(
    () =>
      Gesture.Tap()
        .maxDuration(260)
        .onEnd((e) => {
          // ブロック上のタップはブロック側が処理する。ヒットテストが
          // 漏れて空きマス側へ届いた場合でも、ブロック矩形内なら追加を
          // 開かない（生活ブロックをタップして「予定を追加」が開く事故防止）
          const hitBlock = [...lifeItems, ...items].some((it) => {
            const laneW = dayW / it.lanes;
            const left = it.lane * laneW + 3;
            const top = Math.max(0, it.s) * PXMIN + 3;
            return (
              e.x >= left &&
              e.x <= left + laneW - 6 &&
              e.y >= top &&
              e.y <= top + drawH(it)
            );
          });
          if (hitBlock) return;
          runOnJS(onSlotPress)(ymd, e.y);
        }),
    [ymd, onSlotPress, items, lifeItems, dayW]
  );
  return (
    <View
      style={[styles.dayCol, { width: dayW, zIndex: raised ? 20 : 1 }]}
    >
      {/* 30分マス（Web の .tt2-cell） */}
      {Array.from({ length: 48 }, (_, i) => (
        <View key={i} style={styles.cell}>
          <View style={[styles.cellInner, isToday && styles.cellInnerToday]} />
        </View>
      ))}
      {/* 空きマスのタップ当たり判定（ブロックより背面。
          ブロック上のタップはブロック側のジェスチャが処理する） */}
      {/* Phase 14: Web では RNGH が検出ビューに touch-action:none を付ける
          ため、この全面レイヤーがブラウザのスクロール開始を奪っていた
          （実測: 空きマス/ブロック起点のドラッグで scroll 量ゼロ）。
          touchAction="auto" でブラウザにスクロールを返し、静止タップの
          ときだけ Tap が成立する（ドラッグ時は pointercancel で Tap が
          キャンセルされ、残りは slotPress のスクロールガードが弾く）。
          ネイティブでは touchAction は無視される（競合解決は Pan 側の
          blocksExternalGesture が担う）。 */}
      <GestureDetector gesture={slotTap} touchAction="auto">
        <Animated.View style={StyleSheet.absoluteFill} collapsable={false} />
      </GestureDetector>
      {/* 生活ブロック: 背景トーンで描くが、通常時もタップで編集を開ける
          （ドラッグ/リサイズは編集モード（予定 OFF）でのみ）。
          以前は通常時 pointerEvents="none" で、ブロックをタップすると
          空きマスの追加フォームが開いてしまい「予定を変更できない」
          と誤認されていた */}
      {lifeItems.map((it) => {
        const laneW = dayW / it.lanes;
        return (
          <EventBlock
            key={evKey(it.ev)}
            ev={it.ev}
            dayIndex={dayIndex}
            dayW={dayW}
            top={Math.max(0, it.s) * PXMIN + 3}
            height={drawH(it)}
            left={it.lane * laneW + 3}
            width={laneW - 6}
            draggable={lifeInteractive}
            life
            onCommit={onCommit}
            onActiveChange={onActiveChange}
            onDragTarget={onDragTarget}
            onEdit={onEdit}
            scrollGuardRef={scrollGuardRef}
            scrollRefs={scrollRefs}
          />
        );
      })}
      {/* ドロップ先ハイライト（Web の .tt2-drop） */}
      {drop ? (
        <View
          pointerEvents="none"
          style={[
            styles.dropBox,
            {
              top: drop.ns * PXMIN + 3,
              // 日跨ぎ移動では ne が 1440 を超えるため表示だけ当日内に丸める
              height: Math.max(
                24,
                (Math.min(drop.ne, DAY_MIN) - drop.ns) * PXMIN - 6
              ),
            },
          ]}
        />
      ) : null}
      {/* 現在時刻ライン（Web の .tt2-now: 今日の列だけ・赤） */}
      {isToday && showNow ? (
        <View
          pointerEvents="none"
          style={[styles.nowLine, { top: nowMin * PXMIN }]}
        >
          <View style={styles.nowDot} />
        </View>
      ) : null}
      {items.map((it) => {
        const laneW = dayW / it.lanes;
        return (
          <EventBlock
            key={evKey(it.ev)}
            ev={it.ev}
            dayIndex={dayIndex}
            dayW={dayW}
            top={Math.max(0, it.s) * PXMIN + 3}
            height={drawH(it)}
            left={it.lane * laneW + 3}
            width={laneW - 6}
            // 日跨ぎ予定の継続ブロック（開始日以外の列）はドラッグ不可
            // （タップ編集のみ。開始列のブロックから実時間で移動できる）
            draggable={!it.ev.recurring && ymd === it.ev.start.slice(0, 10)}
            onCommit={onCommit}
            onActiveChange={onActiveChange}
            onDragTarget={onDragTarget}
            onEdit={onEdit}
            scrollGuardRef={scrollGuardRef}
            scrollRefs={scrollRefs}
          />
        );
      })}
    </View>
  );
});

/* ---------- 予定ブロック（280ms 長押し→移動/端リサイズ / タップ→編集） ---------- */
/**
 * ドラッグ仕様は Web 版 TimeGrid が正:
 * - ブロックは指に 1:1 で追随し、スナップ先は .tt2-drop のゴーストだけが示す
 * - 移動/リサイズの確定時刻は絶対グリッド snap30(元の分 + 移動量) で決まる
 *   （相対丸めだと 10:07 の予定が 10:37 に残る）
 * - 離した瞬間に 180ms cubic-bezier(.25,.8,.3,1) でスナップ先へ滑らせ、確定は即時
 * - 動かさずに離したら編集を開く（日跨ぎ予定の誤確定・切り捨て防止）
 *
 * Phase 8 のネイティブ堅牢化（実機で「掴むと落ちる」「スクロールで編集が
 * 開く」への対応）:
 * - ジェスチャは単一の Pan のみ。Gesture.Race(Tap) を廃止した。タップ判定は
 *   Pan 自身のタッチストリーム（onTouchesDown/Move/Up/Cancelled）で自前で
 *   行い、指が 10px を超えて動いたら／ScrollView に奪われてキャンセルされたら
 *   必ず無効になる（= スクロールで編集が開かない）。
 * - ジェスチャオブジェクトは useMemo で一度だけ作り、再レンダーで差し替えない
 *   （ドラッグ中の setLabel 再レンダーで認識器が付け替わるのが実機クラッシュの
 *   一因と判断）。最新 props / コールバックは ref + SharedValue 経由で読む。
 * - ワークレット内では数値演算と SharedValue の読み書きだけを行い、日付整形
 *   などの非ワークレット JS 関数は絶対に直接呼ばない（従来は onUpdate から
 *   useCallback の JS 関数 = addDays/parseYmd 等を同期呼びしており、ネイティブ
 *   では例外→アプリ終了になり得た。Web では素通りするため検出できなかった）。
 *   JS 側へは runOnJS に数値だけを渡す。
 *
 * Phase 14 のスクロール競合対策（時間割の中で動けない問題）:
 * - Web: RNGH は検出ビューに touch-action:none を付けるため、グリッド全面を
 *   覆う検出ビュー（本ブロックと空きマスの Tap レイヤー）がブラウザの
 *   スクロール開始を奪っていた。対策は検出側の touchAction 制御 —
 *   通常時は 'auto' でスクロールに譲り、Pan 武装中だけ 'none' にする
 *   （空きマス側は常時 'auto'）。
 * - ネイティブ: Pan に blocksExternalGesture(両スクローラ) を付け、
 *   スクローラが Pan の失敗を待つ関係にした。長押し前の移動で Pan は
 *   失敗 → スクロール開始。武装後はスクロールをブロック → ドラッグ成立。
 * - 時間割モーダルには専用の GestureHandlerRootView を入れた
 *   （CalendarScreen 側。RN Modal の作法として RNGH が要求するもの）。
 */
function snap30w(v: number): number {
  'worklet';
  return Math.round(v / 30) * 30;
}
function clampW(v: number, lo: number, hi: number): number {
  'worklet';
  return Math.min(hi, Math.max(lo, v));
}

/** blocksExternalGesture が受け取る ref 形への変換（実行時は
 * ref.current.handlerTag だけが読まれる） */
const asGestureRef = (
  r: React.RefObject<unknown>
): React.RefObject<React.ComponentType | undefined | null> =>
  r as unknown as React.RefObject<React.ComponentType | undefined | null>;

const EventBlock = React.memo(function EventBlock({
  ev,
  dayIndex,
  dayW,
  top,
  height,
  left,
  width,
  draggable,
  life,
  onCommit,
  onActiveChange,
  onDragTarget,
  onEdit,
  scrollGuardRef,
  scrollRefs,
}: {
  ev: CalEvent;
  dayIndex: number;
  dayW: number;
  top: number;
  height: number;
  left: number;
  width: number;
  draggable: boolean;
  /** 生活ブロック（編集モード時）: 背景トーンの見た目にする */
  life?: boolean;
  onCommit: (ev: CalEvent, ns: string, ne: string) => void;
  onActiveChange: (key: string | null) => void;
  onDragTarget: (t: DropTarget) => void;
  onEdit: (ev: CalEvent) => void;
  /** Phase 9（項目1）: スクロール中/直後のタップで編集を開かないための共有ガード */
  scrollGuardRef?: { current: { active: boolean; lastEnd: number } };
  /** Phase 14: スクロールとの競合解決（blocksExternalGesture の解決先） */
  scrollRefs?: ScrollRefs;
}) {
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const rt = useSharedValue(0); // リサイズ: 上端の移動量
  const rh = useSharedValue(0); // リサイズ: 高さの増減
  const grabbing = useSharedValue(false);
  const moved = useSharedValue(false);
  const lastSnap = useSharedValue('');
  // ジェスチャのモードは押下位置で決める（Web 版 tt2 の startGesture と同じ単一判定）:
  // 上端/下端 18px = リサイズ、それ以外 = 移動
  const zone = useSharedValue<'move' | 'top' | 'bottom'>('move');
  // タップ判定（自前）: 押下位置と「まだタップとして有効か」
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  const tapOk = useSharedValue(false);
  const activated = useSharedValue(false);
  // ワークレットから読む幾何・可否（最新 props を effect で同期する）
  const startMinSV = useSharedValue(0);
  const effEndSV = useSharedValue(0);
  const dayIndexSV = useSharedValue(0);
  const dayWSV = useSharedValue(0);
  const heightSV = useSharedValue(0);
  const draggableSV = useSharedValue(true);
  const [label, setLabel] = useState<string | null>(null);
  // Phase 14（Web）: 検出ビューの touch-action 制御。通常時は 'auto' で
  // ブラウザのスクロールに譲り（素のドラッグ = スクロール）、長押しで
  // Pan が武装した瞬間に 'none' へ切り替えて、以後の指の動きをブラウザに
  // 奪われずドラッグへ使う。ネイティブでは touchAction は無視される。
  const [taNone, setTaNone] = useState(false);

  const startMin = minutesOf(ev.start);
  // Phase 9（項目10）: 実効終了は「実時間」基準。従来は Web の originEnd と
  // 同じ max(開始+30, 終了の時刻分) で、日跨ぎ予定（23:00〜翌1:00）は
  // 終了が開始+30分に潰れていた。そのためドラッグ/リサイズの確定値が
  // 30 分の予定に化けて保存されるデータ破壊があった。
  // effEnd は開始日 0:00 からの絶対分（1440 を超え得る）として保持し、
  // ISO 化は isoFromMinutesAbs（日繰り上げ対応）で行う。
  const realDurMin = Math.max(
    30,
    Math.round((Date.parse(ev.end) - Date.parse(ev.start)) / 60000) || 30
  );
  const effEnd = startMin + realDurMin;
  const startDay = ev.start.slice(0, 10);

  useEffect(() => {
    tx.value = 0;
    ty.value = 0;
    rt.value = 0;
    rh.value = 0;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLabel(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ev.start, ev.end]);

  /* ---- JS 側ハンドラ（最新 props を ref 経由で参照し、安定したラッパを
     runOnJS の対象にする。ワークレットからは数値だけが渡ってくる） ---- */
  const jsRef = useRef({
    tap: () => {},
    info: (_mode: number, _idx: number, _ns: number, _ne: number) => {},
    commitMove: (_idx: number, _ns: number, _ne: number) => {},
    commitResize: (_ns: number, _ne: number) => {},
    active: () => {},
    inactive: () => {},
    clearTarget: () => {},
    disarm: () => {},
  });
  useEffect(() => {
    jsRef.current = {
    tap: () => {
      // Phase 9（項目1）: 編集を開く唯一の入口。スクロール中/直後（250ms）は
      // 絶対に開かない。Phase 8 の自前タップ判定だけでは、ScrollView が
      // タッチを奪った際の Move/Cancelled 配信がネイティブで保証されず、
      // tapOk が生きたまま指離しで発火する経路が残っていた。
      const g = scrollGuardRef?.current;
      if (g && (g.active || Date.now() - g.lastEnd < 250)) return;
      onEdit(ev);
    },
    info: (mode, idx, ns, ne) => {
      if (mode === 0) {
        const day = addDays(startDay, idx - dayIndex);
        const d = parseYmd(day);
        setLabel(
          `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(isoFromMinutesAbs(day, ns))}–${fmtTime(isoFromMinutesAbs(day, ne))}`
        );
        onDragTarget({ day, ns, ne });
      } else {
        const d = parseYmd(startDay);
        setLabel(
          `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(isoFromMinutesAbs(startDay, ns))}–${fmtTime(isoFromMinutesAbs(startDay, ne))}`
        );
        onDragTarget({ day: startDay, ns, ne });
      }
    },
    commitMove: (idx, ns, ne) => {
      setTaNone(false); // Phase 14: 武装解除（touch-action を 'auto' へ戻す）
      onActiveChange(null);
      onDragTarget(null);
      const day = addDays(startDay, idx - dayIndex);
      const nsIso = isoFromMinutesAbs(day, ns);
      const neIso = isoFromMinutesAbs(day, ne);
      setLabel(null);
      if (nsIso === ev.start.slice(0, 16) && neIso === ev.end.slice(0, 16)) {
        return; // 変化なし（グライド後の transform は ev 更新時の effect で戻る）
      }
      hapticSelection(); // Phase 10: スナップ着地の触覚
      onCommit(ev, nsIso, neIso);
    },
    commitResize: (ns, ne) => {
      setTaNone(false); // Phase 14: 武装解除
      onActiveChange(null);
      onDragTarget(null);
      const nsIso = isoFromMinutesAbs(startDay, ns);
      const neIso = isoFromMinutesAbs(startDay, ne);
      setLabel(null);
      if (nsIso === ev.start.slice(0, 16) && neIso === ev.end.slice(0, 16)) {
        return;
      }
      hapticSelection(); // Phase 10: スナップ着地の触覚
      onCommit(ev, nsIso, neIso);
    },
    active: () => {
      // Phase 14: 武装した瞬間に touch-action を 'none' へ（Web で以後の
      // 動きをブラウザのスクロールに奪われないようにする）
      setTaNone(true);
      onActiveChange(evKey(ev));
    },
    inactive: () => {
      setTaNone(false);
      onActiveChange(null);
      onDragTarget(null);
      setLabel(null);
    },
    clearTarget: () => onDragTarget(null),
    disarm: () => setTaNone(false),

    };
  });
  const jsTap = useCallback(() => jsRef.current.tap(), []);
  const jsInfo = useCallback(
    (mode: number, idx: number, ns: number, ne: number) =>
      jsRef.current.info(mode, idx, ns, ne),
    []
  );
  const jsCommitMove = useCallback(
    (idx: number, ns: number, ne: number) =>
      jsRef.current.commitMove(idx, ns, ne),
    []
  );
  const jsCommitResize = useCallback(
    (ns: number, ne: number) => jsRef.current.commitResize(ns, ne),
    []
  );
  const jsActive = useCallback(() => jsRef.current.active(), []);
  const jsInactive = useCallback(() => jsRef.current.inactive(), []);
  const jsClearTarget = useCallback(() => jsRef.current.clearTarget(), []);
  const jsDisarm = useCallback(() => jsRef.current.disarm(), []);

  // ワークレット用 SharedValue へ最新 props を同期（毎レンダー）
  useEffect(() => {
    startMinSV.value = startMin;
    effEndSV.value = effEnd;
    dayIndexSV.value = dayIndex;
    dayWSV.value = dayW;
    heightSV.value = height;
    draggableSV.value = draggable;
  });

  /**
   * 単一 Pan ジェスチャ（useMemo で不変）:
   * - 武装は 280ms の静止長押し（activateAfterLongPress）。武装前の移動は
   *   認識器が失敗しスクロールに渡る。
   * - タップ（編集）はタッチストリームで自前判定: 10px 超の移動・複数指・
   *   キャンセル（= スクロールに奪われた）で必ず無効化される。
   * - ワークレット内は数値演算のみ。JS へは runOnJS(数値) だけ。
   */
  const gesture = useMemo(
    () => {
      const pan = Gesture.Pan().activateAfterLongPress(280);
      // Phase 14: スクローラ（縦・横）のネイティブジェスチャが、この Pan の
      // 「失敗」を待ってから始まる関係にする。長押し前に指が動けば Pan は
      // 失敗してスクロールが始まり、長押しが成立（武装）すればそのタッチの
      // 間スクロールはブロックされてドラッグが成立する。
      // ※ ネイティブ専用。Web ではブラウザのスクロール可否は touch-action
      // が決める（検出側で制御済み）うえ、関係を Web のオーケストレータに
      // 載せるとスクローラの Native ハンドラがドラッグ中の Pan を打ち消す
      // 副作用が実測された（長押しドラッグが移動途中でキャンセルされる）。
      if (scrollRefs && Platform.OS !== 'web') {
        pan.blocksExternalGesture(
          asGestureRef(scrollRefs.v),
          asGestureRef(scrollRefs.h)
        );
      }
      return pan
        .onTouchesDown((e) => {
          'worklet';
          const t = e.changedTouches[0];
          if (t) {
            downX.value = t.x;
            downY.value = t.y;
          }
          tapOk.value = e.numberOfTouches === 1 && e.allTouches.length === 1;
        })
        .onTouchesMove((e) => {
          'worklet';
          if (e.allTouches.length > 1) {
            tapOk.value = false;
            return;
          }
          const t = e.changedTouches[0];
          if (
            t &&
            Math.hypot(t.x - downX.value, t.y - downY.value) > 10
          ) {
            tapOk.value = false;
          }
        })
        .onTouchesUp(() => {
          'worklet';
          // 武装済み（長押し成立）の指離しは onEnd 側が処理する
          if (tapOk.value && !activated.value) {
            runOnJS(jsTap)();
          }
          tapOk.value = false;
        })
        .onTouchesCancelled(() => {
          'worklet';
          tapOk.value = false;
        })
        .onBegin((e) => {
          'worklet';
          // Phase 28b: 実高さ化で短いブロック（例 24px）は端ゾーン 18px
          // 同士が重なり 'move' に到達できなくなるため、端ゾーンは
          // 高さの 1/3 を上限に縮める（54px 以上では従来どおり 18px）。
          const edge = Math.min(EDGE, heightSV.value / 3);
          zone.value =
            e.y <= edge ? 'top' : e.y >= heightSV.value - edge ? 'bottom' : 'move';
        })
        .onStart(() => {
          'worklet';
          activated.value = true;
          if (!draggableSV.value) return;
          grabbing.value = true;
          moved.value = false;
          lastSnap.value = '';
          runOnJS(jsActive)();
          if (zone.value === 'move') {
            runOnJS(jsInfo)(0, dayIndexSV.value, startMinSV.value, effEndSV.value);
          }
        })
        .onUpdate((e) => {
          'worklet';
          if (!draggableSV.value || !grabbing.value) return;
          const dur = effEndSV.value - startMinSV.value;
          if (zone.value === 'move') {
            tx.value = e.translationX;
            ty.value = e.translationY;
            if (Math.hypot(e.translationX, e.translationY) > 5) {
              moved.value = true;
            }
            const idx = clampW(
              dayIndexSV.value + Math.round(e.translationX / dayWSV.value),
              0,
              6
            );
            const ns = clampW(
              snap30w(startMinSV.value + e.translationY / PXMIN),
              0,
              DAY_MIN - 30
            );
            const key = `${idx}:${ns}`;
            if (key !== lastSnap.value) {
              lastSnap.value = key;
              runOnJS(jsInfo)(0, idx, ns, ns + dur);
            }
          } else {
            if (Math.abs(e.translationY) > 6) moved.value = true;
            const dyMin = e.translationY / PXMIN;
            let ns: number;
            let ne: number;
            if (zone.value === 'top') {
              ns = clampW(snap30w(startMinSV.value + dyMin), 0, effEndSV.value - 30);
              ne = effEndSV.value;
              rt.value = e.translationY;
              rh.value = -e.translationY;
            } else {
              ns = startMinSV.value;
              ne = clampW(
                snap30w(effEndSV.value + dyMin),
                startMinSV.value + 30,
                startMinSV.value + 2880
              );
              rh.value = e.translationY;
            }
            const key = `r${ns}:${ne}`;
            if (key !== lastSnap.value) {
              lastSnap.value = key;
              runOnJS(jsInfo)(1, dayIndexSV.value, ns, ne);
            }
          }
        })
        .onEnd((e) => {
          'worklet';
          if (!draggableSV.value) return;
          const dur = effEndSV.value - startMinSV.value;
          if (!moved.value) {
            // 長押ししたが動かさずに離した = Web と同じく編集を開く（確定はしない）
            tx.value = 0;
            ty.value = 0;
            rt.value = 0;
            rh.value = 0;
            runOnJS(jsInactive)();
            runOnJS(jsTap)();
            return;
          }
          if (zone.value === 'move') {
            const idx = clampW(
              dayIndexSV.value + Math.round(e.translationX / dayWSV.value),
              0,
              6
            );
            const ns = clampW(
              snap30w(startMinSV.value + e.translationY / PXMIN),
              0,
              DAY_MIN - 30
            );
            // スナップ先へ 180ms で滑らせる（Web の glide）。確定は即時。
            tx.value = withTiming((idx - dayIndexSV.value) * dayWSV.value, {
              duration: GLIDE_MS,
              easing: GLIDE_EASING,
            });
            ty.value = withTiming((ns - startMinSV.value) * PXMIN, {
              duration: GLIDE_MS,
              easing: GLIDE_EASING,
            });
            runOnJS(jsCommitMove)(idx, ns, ns + dur);
          } else {
            const dyMin = e.translationY / PXMIN;
            let ns: number;
            let ne: number;
            if (zone.value === 'top') {
              ns = clampW(snap30w(startMinSV.value + dyMin), 0, effEndSV.value - 30);
              ne = effEndSV.value;
              rt.value = withTiming((ns - startMinSV.value) * PXMIN, {
                duration: GLIDE_MS,
                easing: GLIDE_EASING,
              });
              rh.value = withTiming(-(ns - startMinSV.value) * PXMIN, {
                duration: GLIDE_MS,
                easing: GLIDE_EASING,
              });
            } else {
              ns = startMinSV.value;
              ne = clampW(
                snap30w(effEndSV.value + dyMin),
                startMinSV.value + 30,
                startMinSV.value + 2880
              );
              rh.value = withTiming((ne - effEndSV.value) * PXMIN, {
                duration: GLIDE_MS,
                easing: GLIDE_EASING,
              });
            }
            runOnJS(jsCommitResize)(ns, ne);
          }
        })
        .onFinalize(() => {
          'worklet';
          grabbing.value = false;
          if (activated.value) {
            runOnJS(jsClearTarget)();
          }
          activated.value = false;
          tapOk.value = false;
          // Phase 14: どの経路で終わっても武装を解除する（touch-action 復帰）
          runOnJS(jsDisarm)();
        });
    },
    // SharedValue と安定ラッパだけに依存する（再生成しない）
    [
      tx, ty, rt, rh, grabbing, moved, lastSnap, zone,
      downX, downY, tapOk, activated,
      startMinSV, effEndSV, dayIndexSV, dayWSV, heightSV, draggableSV,
      jsTap, jsInfo, jsCommitMove, jsCommitResize, jsActive, jsInactive,
      jsClearTarget, jsDisarm, scrollRefs,
    ]
  );

  const animStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value + rt.value },
      { scale: grabbing.value ? withTiming(1.02, { duration: 130 }) : withTiming(1, { duration: 130 }) },
    ],
    height: height + rh.value,
    zIndex: grabbing.value ? 40 : 1,
    // Web の .tt2-ev.armed: outline 2px rgba(59,91,255,.55) + 影 0 10px 24px rgba(15,23,42,.18)
    borderColor: grabbing.value ? 'rgba(59,91,255,0.55)' : 'rgba(100,116,139,0.12)',
    borderWidth: grabbing.value ? 2 : 1,
    shadowOpacity: grabbing.value ? 0.18 : 0.07,
    shadowRadius: grabbing.value ? 24 : 8,
  }));

  // Phase 28b: 実高さで描くため、低いブロックは中身を詰める（箱は伸ばさない）。
  // 時刻行まで入るのは 52px 以上。それ未満はタイトルだけ、30px 未満は
  // タイトル1行＋小さめの文字にする。ドラッグ中の時刻ラベルも時刻行に
  // 載るため短いブロックでは出ないが、ドロップ先ゴーストが行き先を
  // 示すので操作上の情報は失われない。
  const showTime = height >= 52;
  const tiny = height < 30;

  return (
    <GestureDetector
      gesture={gesture}
      // Phase 14（Web）: 通常時は 'auto'（素のドラッグはブラウザの
      // スクロールに譲る）。武装中だけ 'none'（ドラッグを奪われない）。
      touchAction={taNone ? 'none' : 'auto'}
    >
      <Animated.View
        style={[
          styles.block,
          life
            ? styles.blockLife
            : { backgroundColor: tintOf(ev.color, 0.16) },
          { top, left, width },
          animStyle,
        ]}
      >
        {!life ? (
          <View
            pointerEvents="none"
            style={[styles.blockAccent, { backgroundColor: hexOf(ev.color) }]}
          />
        ) : null}
        <Text
          style={[
            styles.blockTitle,
            life && styles.blockLifeText,
            tiny && styles.blockTitleTiny,
          ]}
          numberOfLines={tiny ? 1 : 2}
        >
          {ev.title}
        </Text>
        {showTime ? (
          <Text style={[styles.blockTime, life && styles.blockLifeText]}>
            {label || `${fmtTime(ev.start)}–${fmtTime(ev.end)}`}
          </Text>
        ) : null}
        {draggable && height >= 56 ? (
          <>
            <View style={styles.edgeTop} pointerEvents="none">
              <View style={styles.edgeBar} />
            </View>
            <View style={styles.edgeBottom} pointerEvents="none">
              <View style={styles.edgeBar} />
            </View>
          </>
        ) : null}
      </Animated.View>
    </GestureDetector>
  );
});

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 },
  errText: { fontFamily: FONT, color: C.red, fontSize: 14 },
  // 週移動バー（項目11）
  weekNav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingTop: 8,
    paddingBottom: 6,
    paddingHorizontal: 2,
  },
  weekNavBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.10)',
  },
  weekNavLabel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '600',
    color: C.ink,
    marginHorizontal: 6,
    fontVariant: ['tabular-nums'],
  },
  weekTodayBtn: {
    marginLeft: 'auto',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.10)',
  },
  weekTodayBtnOff: { opacity: 0.55 },
  weekTodayText: { fontFamily: FONT, fontSize: 12, fontWeight: '600', color: C.ink },
  // Phase 21: 週ナビ右端の追加ボタン（週ナビの丸ボタンと同じガラス調）
  weekAddBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.10)',
    marginLeft: 6,
  },
  // Phase 35: 週/月 切替（週ナビ左端のピル型セグメント）
  segWrap: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.10)',
    borderRadius: 999,
    padding: 2,
    marginRight: 4,
  },
  segBtn: {
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segBtnOn: { backgroundColor: C.charcoal },
  segText: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '600',
    color: C.slate,
  },
  segTextOn: { color: '#fff' },
  // Phase 35: 月グリッド
  mWdRow: { flexDirection: 'row', paddingTop: 2, paddingBottom: 5 },
  mWdText: {
    fontFamily: FONT,
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '500',
    color: C.slate,
  },
  mRow: {
    flexDirection: 'row',
    flex: 1,
    borderTopWidth: 1,
    borderTopColor: C.hair,
  },
  mCell: { flex: 1, alignItems: 'center', paddingTop: 5 },
  mNum: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mNumToday: { backgroundColor: C.charcoal },
  mNumText: {
    fontFamily: FONT,
    fontSize: 13.5,
    fontWeight: '500',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  mBars: { marginTop: 3, width: '88%', gap: 2 },
  // Phase 35b: 予定名入りのラベル帯（淡い背景は tintOf、文字色は予定色）
  mStrip: {
    height: 13,
    borderRadius: 3,
    paddingHorizontal: 3,
    justifyContent: 'center',
  },
  mStripText: {
    fontFamily: FONT,
    fontSize: 9,
    lineHeight: 11,
    fontWeight: '600',
  },
  mMore: {
    fontFamily: FONT,
    fontSize: 9,
    color: C.faint,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  // Phase 35: 日リストのボトムシート
  sheetRoot: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 80,
  },
  sheetBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(15,23,42,0.32)',
  },
  sheetPanel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '80%',
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    overflow: 'hidden',
    paddingBottom: 10,
    ...glassShadow,
    ...glassBlur,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 38,
    height: 4.5,
    borderRadius: 3,
    backgroundColor: 'rgba(100,116,139,0.35)',
    marginTop: 8,
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 6,
  },
  sheetTitle: {
    fontFamily: FONT,
    fontSize: 16,
    fontWeight: '700',
    color: C.ink,
  },
  sheetTodayBadge: {
    backgroundColor: C.ink,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  sheetTodayBadgeText: {
    fontFamily: FONT,
    fontSize: 10.5,
    fontWeight: '500',
    color: '#fff',
  },
  sheetCloseBtn: {
    marginLeft: 'auto',
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.62)',
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 6,
    paddingHorizontal: 18,
  },
  sheetTime: {
    fontFamily: FONT,
    width: 86,
    fontSize: 12.5,
    fontWeight: '500',
    color: C.slate,
    fontVariant: ['tabular-nums'],
    lineHeight: 20,
  },
  sheetTimeLife: { color: C.faint },
  sheetEvTitle: {
    fontFamily: FONT,
    fontSize: 14,
    fontWeight: '600',
    color: C.ink,
    lineHeight: 20,
  },
  sheetEvTitleLife: { color: C.slate, fontWeight: '500' },
  sheetEvCal: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    marginTop: 1,
  },
  sheetEvCalLife: { color: C.faint },
  sheetNone: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  gutterHead: {
    width: GUTTER,
    backgroundColor: 'rgba(255,255,255,0.68)',
    borderRightWidth: 1,
    borderRightColor: 'rgba(100,116,139,0.10)',
    zIndex: 6,
  },
  allDayGutter: {
    flex: 1,
    alignItems: 'center',
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: C.hair,
    borderBottomWidth: 1,
    borderBottomColor: C.hair,
  },
  allDayGutterText: {
    fontFamily: FONT,
    fontSize: 10,
    fontWeight: '500',
    color: C.slate,
  },
  dayHead: { alignItems: 'center', justifyContent: 'flex-end', gap: 1 },
  dowText: { fontFamily: FONT, fontSize: 11, color: C.slate },
  dateCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dateCircleToday: { backgroundColor: C.charcoal },
  dateText: { fontFamily: FONT, fontSize: 15, fontWeight: '500', color: C.ink },
  allDayCell: {
    paddingHorizontal: 2,
    flexDirection: 'column',
    gap: 3,
  },
  allDayChip: {
    fontFamily: FONT,
    fontSize: 10.5,
    fontWeight: '500',
    color: C.ink,
    backgroundColor: 'rgba(255,255,255,0.6)',
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.12)',
    borderRadius: 7,
    paddingVertical: 2,
    paddingHorizontal: 5,
    overflow: 'hidden',
  },
  gutterBody: {
    width: GUTTER,
    backgroundColor: 'rgba(255,255,255,0.68)',
    borderRightWidth: 1,
    borderRightColor: 'rgba(100,116,139,0.10)',
    zIndex: 6,
  },
  timeLabel: {
    fontFamily: FONT,
    position: 'absolute',
    right: 7,
    fontSize: 10,
    color: C.faint,
    fontVariant: ['tabular-nums'],
  },
  dayCol: { position: 'relative' },
  cell: { height: SLOT_H, padding: 1.5 },
  cellInner: {
    flex: 1,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(100,116,139,0.20)',
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  cellInnerToday: {
    backgroundColor: 'rgba(59,91,255,0.05)',
    borderColor: 'rgba(59,91,255,0.18)',
  },
  dropBox: {
    position: 'absolute',
    left: 3,
    right: 3,
    borderRadius: 10,
    backgroundColor: 'rgba(59,91,255,0.15)',
    borderWidth: 1.5,
    borderColor: 'rgba(59,91,255,0.5)',
    zIndex: 2,
  },
  // 生活ブロック（背景レイヤー）: slate の淡いティント + 小さなラベル。
  // 通常予定（zIndex 1〜）より背面の zIndex 0、pointerEvents は none。
  lifeBlock: {
    position: 'absolute',
    left: 3,
    right: 3,
    borderRadius: 10,
    backgroundColor: 'rgba(90,100,117,0.16)',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(90,100,117,0.4)',
    zIndex: 0,
    paddingTop: 3,
    alignItems: 'center',
  },
  lifeBlockText: {
    fontFamily: FONT,
    fontSize: 9.5,
    fontWeight: '500',
    color: C.faint,
  },
  allDayChipLife: {
    color: C.faint,
    backgroundColor: 'rgba(90,100,117,0.08)',
    borderColor: 'rgba(100,116,139,0.08)',
  },
  nowLine: {
    position: 'absolute',
    left: 2,
    right: 2,
    height: 2,
    borderRadius: 2,
    backgroundColor: C.red,
    opacity: 0.75,
    zIndex: 3,
  },
  nowDot: {
    position: 'absolute',
    left: -1,
    top: -3,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: C.red,
  },
  block: {
    position: 'absolute',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(100,116,139,0.12)',
    backgroundColor: 'rgba(255,255,255,0.88)',
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.07,
    shadowRadius: 8,
    elevation: 3,
    overflow: 'hidden',
  },
  // 編集モードの生活ブロック: 背景レイヤーと同じ slate トーン
  blockLife: {
    backgroundColor: 'rgba(90,100,117,0.16)',
    borderStyle: 'dashed',
    borderColor: 'rgba(90,100,117,0.4)',
    shadowOpacity: 0,
    elevation: 0,
  },
  blockLifeText: { color: C.faint },
  blockAccent: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3.5,
  },
  blockTitle: {
    fontFamily: FONT,
    fontSize: 11,
    fontWeight: '500',
    color: C.ink,
    lineHeight: 14,
    textAlign: 'center',
  },
  // Phase 28b: 30px 未満の短いブロック用（タイトル1行に収める）
  blockTitleTiny: { fontSize: 10, lineHeight: 13 },
  blockTime: {
    fontFamily: FONT,
    fontSize: 9.5,
    color: C.slate,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  edgeTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: EDGE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  edgeBottom: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: EDGE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  edgeBar: {
    width: 22,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: 'rgba(100,116,139,0.40)',
  },
});
