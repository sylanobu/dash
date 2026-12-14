import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { GestureHandlerRootView, ScrollView as GHScrollView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CalEvent, CalResponse } from '../lib/api';
import {
  ensureCalWeek,
  refreshCalWeek,
  replaceCalData,
  useCalStore,
} from '../lib/calStore';
import {
  WEEK,
  addDays,
  fmtDateMd,
  fmtTime,
  mondayOf,
  parseYmd,
  todayJst,
} from '../lib/date';
import { isLifeBlock } from '../lib/lifeBlocks';

/** 予定色（#RRGGBB）を正規化。取れなければ青（色分けの軸はカレンダー色） */
function calColorOf(color: string | undefined): string {
  const m = /^#([0-9a-fA-F]{6})/.exec((color || '').trim());
  return m ? `#${m[1]}` : C.blue;
}
import {
  effectiveHiddenNames,
  useHiddenCalendars,
  useShownCalendars,
} from '../lib/prefs';
import { C, FONT, common, glassBlur, glassShadow } from '../lib/theme';
import { useTabBarClearance } from '../lib/useTabBarClearance';
import { requestResync, useResyncHandler } from '../lib/resync';
import { useEventMutations } from '../lib/useEventMutations';
import type { EventSaveRequest } from '../lib/useEventMutations';
import { ErrorBoundary } from './ErrorBoundary';
import { EventAddPopup, EventEditPopup } from './EventEditor';
import { Switch } from './fields';
import { GlassFill } from './GlassFill';
import {
  WebPullRefreshIndicator,
  useWebPullToRefresh,
} from './PullToRefresh';
import TimetableScreen from './TimetableScreen';
import { Btn, ChevronLeftIcon, ChevronRightIcon, Flash, PlusIcon, XIcon, useFlash } from './ui';

function evOnDay(ev: CalEvent, ymd: string): boolean {
  const s = ev.start.slice(0, 10);
  const e = ev.end.slice(0, 10);
  if (ev.allDay) return s <= ymd && ymd < e;
  // Phase 9（項目10）: 日跨ぎの時間指定は、開始日だけでなく「触れている日」
  // すべてに出す（従来は開始日のみで、終了日の 0:00〜終了時刻の占有が
  // 週リストから消えていた）。終了日は終了時刻が 0:00 を過ぎる場合だけ。
  const endMin = Number(ev.end.slice(11, 13)) * 60 + Number(ev.end.slice(14, 16));
  return (s <= ymd && ymd < e) || (ymd === e && endMin > 0);
}

function evTimeLabel(ev: CalEvent): string {
  if (ev.allDay) return '終日';
  return `${fmtTime(ev.start)}–${fmtTime(ev.end)}`;
}

/** 1.5 のような1桁小数 + "h"（Web 版 WeekMini の h1 と同じ） */
function h1(m: number): string {
  return (m / 60).toFixed(1) + 'h';
}
/** 空き時間の表示（Web 版 hFree と同じ） */
function hFree(m: number): string {
  if (m <= 0) return '0h';
  return m % 60 === 0 ? `${m / 60}h` : (m / 60).toFixed(1) + 'h';
}

const MINI_H = 96;

/** 日跨ぎ予定をその日の区間（分）に切り取る。触れていない日は null。 */
function segmentOfDay(
  ev: CalEvent,
  ymd: string
): { startMin: number; endMin: number } | null {
  const startDay = ev.start.slice(0, 10);
  const endDay = ev.end.slice(0, 10);
  if (ymd < startDay || ymd > endDay) return null;
  const startMin =
    startDay < ymd
      ? 0
      : Number(ev.start.slice(11, 13)) * 60 + Number(ev.start.slice(14, 16));
  const endMin =
    endDay > ymd
      ? 1440
      : Number(ev.end.slice(11, 13)) * 60 + Number(ev.end.slice(14, 16));
  return endMin > startMin ? { startMin, endMin } : null;
}

/**
 * 週間サマリーカード（Web 版 WeekMini / .wk-card）。タップで時間割を全画面表示。
 * Web と同じく「表示中の週」で描く（今週固定ではない）。今日が表示週に無い週は
 * 3つ目の指標が「—」になる。
 */
function WeekMini({
  cal,
  monday,
  today,
  onOpen,
}: {
  cal: CalResponse;
  monday: string;
  today: string;
  onOpen: () => void;
}) {
  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(monday, i)),
    [monday]
  );
  const { dayMin, weekMin, todayMin } = useMemo(() => {
    // 空き計算は生活ブロックを含む全予定で数える（ブロックの主目的はこの計算）
    // 重なった予定は二重に数えないよう、日ごとに区間マージ（union）してから合計する
    const timed = (cal.events || []).filter((ev) => !ev.allDay);
    const dm = days.map((ymd) => {
      const segs = timed
        .map((ev) => segmentOfDay(ev, ymd))
        .filter((s): s is { startMin: number; endMin: number } => !!s)
        .sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
      let total = 0;
      let curStart = -1;
      let curEnd = -1;
      for (const s of segs) {
        if (s.startMin > curEnd) {
          if (curEnd >= 0) total += curEnd - curStart;
          curStart = s.startMin;
          curEnd = s.endMin;
        } else if (s.endMin > curEnd) {
          curEnd = s.endMin;
        }
      }
      if (curEnd >= 0) total += curEnd - curStart;
      return total;
    });
    const ti = days.indexOf(today);
    return {
      dayMin: dm,
      weekMin: dm.reduce((a, b) => a + b, 0),
      todayMin: ti >= 0 ? dm[ti] : null,
    };
  }, [cal, days, today]);
  const timed = useMemo(
    () => (cal.events || []).filter((ev) => !ev.allDay),
    [cal]
  );

  return (
    <Pressable
      style={styles.wkCard}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel="時間割を全画面で開く"
    >
      <GlassFill radius={26} />
      <Text style={styles.wkTitle}>時間割</Text>
      <View style={styles.wkStats}>
        <View style={styles.wkStatCell}>
          <Text style={styles.wkStatVal}>{h1(weekMin)}</Text>
          <Text style={styles.wkStatLabel}>予定の合計</Text>
        </View>
        <View style={[styles.wkStatCell, styles.wkStatDiv]}>
          <Text style={styles.wkStatVal}>{h1(7 * 1440 - weekMin)}</Text>
          <Text style={styles.wkStatLabel}>週の空き</Text>
        </View>
        <View style={[styles.wkStatCell, styles.wkStatDiv]}>
          <Text style={styles.wkStatVal}>
            {todayMin === null ? '—' : h1(1440 - todayMin)}
          </Text>
          <Text style={styles.wkStatLabel}>今日の空き</Text>
        </View>
      </View>

      {/* 曜日ヘッダー */}
      <View style={styles.wkGridRow}>
        <View style={styles.wkGutter} />
        {days.map((ymd) => {
          const dow = parseYmd(ymd).getDay();
          return (
            <Text
              key={ymd}
              style={[
                styles.wkDow,
                dow === 0 && { color: C.red },
                dow === 6 && { color: C.blue },
              ]}
            >
              {WEEK[dow]}
            </Text>
          );
        })}
      </View>
      {/* ミニ時間割 */}
      <View style={[styles.wkGridRow, { marginTop: 4 }]}>
        <View style={[styles.wkGutter, { height: MINI_H }]}>
          <Text style={[styles.wkTime, { top: 0 }]}>0:00</Text>
          <Text style={[styles.wkTime, { top: MINI_H / 2 - 6 }]}>12:00</Text>
          <Text style={[styles.wkTime, { bottom: 0 }]}>24:00</Text>
        </View>
        {days.map((ymd) => (
          <View
            key={ymd}
            style={[styles.wkCol, ymd === today && styles.wkColToday]}
          >
            {timed.map((ev, i) => {
              const seg = segmentOfDay(ev, ymd);
              if (!seg) return null;
              const top = (seg.startMin / 1440) * MINI_H;
              const height = Math.min(
                MINI_H - top,
                Math.max(4, ((seg.endMin - seg.startMin) / 1440) * MINI_H)
              );
              return (
                <View
                  key={i}
                  style={[
                    styles.wkBar,
                    isLifeBlock(ev)
                      ? styles.wkBarLife
                      : { backgroundColor: calColorOf(ev.color) },
                    { top, height },
                  ]}
                />
              );
            })}
          </View>
        ))}
      </View>
      {/* 日ごとの空き */}
      <View style={[styles.wkGridRow, { marginTop: 5 }]}>
        <View style={styles.wkGutter} />
        {days.map((ymd, i) => (
          <Text key={ymd} style={styles.wkTot}>
            {hFree(1440 - dayMin[i])}
          </Text>
        ))}
      </View>
    </Pressable>
  );
}

export default function CalendarScreen() {
  const insets = useSafeAreaInsets();
  const bottomClearance = useTabBarClearance(0);
  const today = todayJst();
  const [monday, setMonday] = useState(() => mondayOf(todayJst()));
  // Phase 11: 予定データは共有ストア（永続キャッシュ + 裏更新）から読む。
  // キャッシュがあればネットワークを待たずに即描画される。
  const store = useCalStore();
  const cal = store.data;
  const err = store.err;
  const [ttOpen, setTtOpen] = useState(false);
  const [editEv, setEditEv] = useState<CalEvent | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [toast, flash] = useFlash();
  const [ttMonday, setTtMonday] = useState(monday);
  // 時間割の「予定を表示」: OFF で生活ブロック編集モード（Phase 8）
  const [ttShowEvents, setTtShowEvents] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const sunday = addDays(monday, 6);

  // Phase 9（項目1）: スクロールしただけで週リスト行の編集が開く問題への対策。
  // RN Pressable の onPress は、スクロール開始で responder が奪われても
  // ネイティブでは確実にキャンセルされず、指を離した瞬間に発火し得る。
  // スクロール状態（ドラッグ/慣性中 + 終了後 250ms）を JS 側で保持し、
  // 編集を開く全ての入口でガードする（スクロール由来のタップは必ず弾く）。
  const scrollGuardRef = useRef({ active: false, lastEnd: 0 });
  const guardBegin = () => {
    scrollGuardRef.current.active = true;
  };
  const guardEnd = () => {
    scrollGuardRef.current.active = false;
    scrollGuardRef.current.lastEnd = Date.now();
  };
  const openEdit = (ev: CalEvent) => {
    const g = scrollGuardRef.current;
    // イベントハンドラ内での時刻参照（render 中ではない）
    // eslint-disable-next-line react-hooks/purity
    if (g.active || Date.now() - g.lastEnd < 250) return;
    setEditEv(ev);
  };

  // 表示週が変わったら、その週のデータを用意する（未取得なら前後週ごと
  // 取得、キャッシュ済みなら即表示のまま裏で更新される）。
  useEffect(() => {
    ensureCalWeek(monday);
  }, [monday]);

  // 編集後の整合用: 表示週だけを取り直す（ミューテーションの load 互換）
  const mondayRef = useRef(monday);
  // eslint-disable-next-line react-hooks/refs
  mondayRef.current = monday;
  const load = useCallback(() => {
    void refreshCalWeek(mondayRef.current);
  }, []);

  // Phase 42: カレンダーページの引っ張り再同期。表示週を強制再取得し、
  // 同じ calStore を読む時間割も次に開いたときに新しい予定で描く。
  // 時間割ページ内には引っ張り操作を付けない（ジェスチャ競合回避）。
  useResyncHandler(
    'calendar',
    useCallback(async (payload) => {
      if (payload.all) return; // 全再同期で calStore は更新済み
      const ok = await refreshCalWeek(mondayRef.current);
      if (!ok) throw new Error('予定の再同期に失敗しました');
    }, [])
  );
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await requestResync('calendar');
    } catch {
      flash('再同期に失敗しました');
    } finally {
      setRefreshing(false);
    }
  }, [flash]);
  const webPull = useWebPullToRefresh(onRefresh, refreshing);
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

  const { handleSaveRequest } = useEventMutations({ cal, setCal, load, flash });
  const onRequestSave = (req: EventSaveRequest) => {
    setEditEv(null);
    setAddOpen(false);
    handleSaveRequest(req);
  };

  const days = useMemo(
    () => Array.from({ length: 7 }, (_, i) => addDays(monday, i)),
    [monday]
  );
  const isThisWeek = monday === mondayOf(today);
  const calendars = cal?.calendars || [];
  // Phase 13（項目D）+ Phase 21: 実効的に非表示なカレンダーの予定は出さない
  // （共有カレンダーは既定で非表示、設定の上書きが優先）
  const hiddenOverrides = useHiddenCalendars();
  const shownOverrides = useShownCalendars();
  const hiddenCals = useMemo(
    () => effectiveHiddenNames(cal?.calendars || [], hiddenOverrides, shownOverrides),
    [cal, hiddenOverrides, shownOverrides]
  );
  const visEvents = useMemo(
    () => (cal?.events || []).filter((ev) => !hiddenCals.includes(ev.calendar)),
    [cal, hiddenCals]
  );
  const visCal = useMemo(
    () => (cal ? { ...cal, events: visEvents } : null),
    [cal, visEvents]
  );

  const onEditDone = useCallback(
    (m: string) => {
      setEditEv(null);
      setAddOpen(false);
      flash(m);
      load();
      setTimeout(load, 3000);
      setTimeout(load, 10000);
    },
    [flash, load, setEditEv, setAddOpen]
  );

  return (
    <View style={common.screen}>
      {/* 見出し（Web の .card h2 形式）+ 週ナビ + 追加 */}
      <View style={[styles.head, { paddingTop: 14 + insets.top }]}>
        <Text style={styles.headTitle} numberOfLines={1}>
          {isThisWeek ? '今週の予定' : '予定'}
        </Text>
        <Text style={styles.headTotal} numberOfLines={1}>
          {fmtDateMd(monday)}–{fmtDateMd(sunday)}
        </Text>
        <View style={styles.calNav}>
          <Pressable
            style={[styles.todayBtn, isThisWeek && styles.todayBtnHidden]}
            onPress={() => !isThisWeek && setMonday(mondayOf(todayJst()))}
            disabled={isThisWeek}
          >
            <Text style={styles.todayBtnText}>今週</Text>
          </Pressable>
          <Pressable
            style={styles.navBtn}
            onPress={() => setMonday(addDays(monday, -7))}
            hitSlop={8}
            accessibilityLabel="前の週"
          >
            <ChevronLeftIcon />
          </Pressable>
          <Pressable
            style={styles.navBtn}
            onPress={() => setMonday(addDays(monday, 7))}
            hitSlop={8}
            accessibilityLabel="次の週"
          >
            <ChevronRightIcon />
          </Pressable>
        </View>
        <Pressable
          style={styles.addBtn}
          onPress={() => setAddOpen(true)}
          hitSlop={8}
          accessibilityLabel="予定を追加"
        >
          <PlusIcon size={16} />
        </Pressable>
      </View>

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
        <GHScrollView
          style={{ flex: 1 }}
          showsVerticalScrollIndicator={false}
          onScrollBeginDrag={guardBegin}
          onMomentumScrollBegin={guardBegin}
          onScrollEndDrag={guardEnd}
          onMomentumScrollEnd={guardEnd}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={onRefresh}
              tintColor={C.blue}
              title="再同期中"
              titleColor={C.slate}
            />
          }
          contentContainerStyle={{
            paddingBottom: bottomClearance,
            paddingHorizontal: 14,
          }}
          {...webPull.touchHandlers}
        >
          {/* 週間サマリーカード（Web と同じく表示中の週で常に出す）。
              生活ブロックは Phase 8 から常時表示（トグル廃止） */}
          <WeekMini
            cal={visCal || cal}
            monday={monday}
            today={today}
            onOpen={() => {
              setTtMonday(monday);
              setTtOpen(true);
            }}
          />

          {/* 週リスト（Web の .cal-week: 区切り線あり・カード背景なし） */}
          <View>
            {days.map((ymd, di) => {
              const d = parseYmd(ymd);
              const evs = visEvents.filter((ev) => evOnDay(ev, ymd));
              return (
                <View
                  key={ymd}
                  style={[styles.dayBlock, di === days.length - 1 && { borderBottomWidth: 0 }]}
                >
                  <View style={styles.dayHead}>
                    <Text style={styles.dayHeadText}>
                      {d.getMonth() + 1}/{d.getDate()}（{WEEK[d.getDay()]}）
                    </Text>
                    {ymd === today ? (
                      <View style={styles.todayBadge}>
                        <Text style={styles.todayBadgeText}>今日</Text>
                      </View>
                    ) : null}
                  </View>
                  {evs.length === 0 ? (
                    <Text style={styles.noneText}>予定なし</Text>
                  ) : (
                    evs.map((ev, i) => {
                      const life = isLifeBlock(ev);
                      return (
                        <Pressable
                          key={ev.href + ev.start + i}
                          style={styles.evRow}
                          onPress={() => openEdit(ev)}
                        >
                          <View
                            style={[
                              styles.evColorBar,
                              {
                                backgroundColor: life
                                  ? 'rgba(90,100,117,0.35)'
                                  : calColorOf(ev.color),
                              },
                            ]}
                          />
                          <Text style={[styles.evTime, life && styles.evTimeLife]}>
                            {evTimeLabel(ev)}
                          </Text>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={[styles.evTitle, life && styles.evTitleLife]}>
                              {ev.title}
                            </Text>
                            <Text style={[styles.evCal, life && styles.evCalLife]}>
                              {ev.calendar}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })
                  )}
                </View>
              );
            })}
          </View>
        </GHScrollView>
      )}
      <WebPullRefreshIndicator
        refreshing={refreshing}
        pullDistance={webPull.pullDistance}
        top={insets.top + 52}
      />

      {/* 時間割フルスクリーン（Web の .ttfull）。
          Phase 8: 別ページとして不透明・画面幅いっぱい（横余白なし）。
          「予定を表示」OFF = 生活ブロック編集モード */}
      <Modal
        visible={ttOpen}
        animationType="fade"
        onRequestClose={() => setTtOpen(false)}
      >
        {/* Phase 14: RN Modal は独立したビュー階層になるため、RNGH の
            ハンドラ/スクロール連携をモーダル内でも正しく効かせるには
            モーダル専用の GestureHandlerRootView が必要（RNGH 公式要件）。
            これが無いと実機で時間割内スクロールの競合解決が効かない。 */}
        <GestureHandlerRootView style={{ flex: 1 }}>
        <View
          style={[
            styles.ttBackdrop,
            { paddingTop: insets.top, paddingBottom: insets.bottom },
          ]}
        >
          <View style={styles.ttHead}>
            <Text style={styles.ttHeadTitle}>時間割</Text>
            <View style={styles.ttEventsToggle}>
              <Text style={styles.ttEventsToggleLabel}>予定を表示</Text>
              <Switch
                value={ttShowEvents}
                onChange={setTtShowEvents}
                accessibilityLabel="予定を表示"
              />
            </View>
            <Pressable
              onPress={() => setTtOpen(false)}
              hitSlop={8}
              accessibilityLabel="閉じる"
              style={{ padding: 4 }}
            >
              <XIcon size={16} strokeWidth={2.2} />
            </Pressable>
          </View>
          {/* Phase 13（項目C）: バナーの出入りで時間割が上下するのを防ぐため、
              文言は常時描画し、通常モードでは透明にする（高さが不変になる） */}
          <Text
            style={[styles.ttEditHint, ttShowEvents && { color: 'transparent' }]}
            accessibilityElementsHidden={ttShowEvents}
            importantForAccessibility={ttShowEvents ? 'no-hide-descendants' : 'auto'}
          >
            生活ブロックの編集モードです（タップ・ドラッグでこの回だけ変更できます）
          </Text>
          <View style={styles.ttPanel}>
            <ErrorBoundary label="時間割">
              <TimetableScreen
                initialMonday={ttMonday}
                showEvents={ttShowEvents}
              />
            </ErrorBoundary>
          </View>
        </View>
        </GestureHandlerRootView>
      </Modal>

      <EventAddPopup
        visible={addOpen}
        calendars={calendars}
        today={today}
        onClose={() => setAddOpen(false)}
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

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
  },
  headTitle: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 1.17,
    // Phase 9: 見出し行が実機幅で溢れ + ボタンが画面外に出ていた。
    // タイトル/期間/ナビ側が縮めるよう flexShrink と minWidth:0 を付ける
    flexShrink: 1,
    minWidth: 0,
  },
  headTotal: {
    fontFamily: FONT,
    marginLeft: 'auto',
    fontSize: 16,
    fontWeight: '500',
    color: C.ink,
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    minWidth: 0,
  },
  calNav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  todayBtn: {
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: 999,
    paddingVertical: 5,
    paddingHorizontal: 10,
  },
  // 今週表示中は「今週」ボタンを幅ゼロに潰し、見出し行の横幅を空ける（項目8）
  todayBtnHidden: {
    opacity: 0,
    width: 0,
    paddingHorizontal: 0,
    borderWidth: 0,
    overflow: 'hidden',
  },
  todayBtnText: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '600',
    color: C.ink,
  },
  navBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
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
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 },
  errText: { fontFamily: FONT, color: C.red, fontSize: 14 },
  // ---- 週間サマリーカード（.wk-card） ----
  wkCard: {
    backgroundColor: C.glass,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 26,
    padding: 16,
    paddingBottom: 12,
    marginBottom: 14,
    ...glassShadow,
    ...glassBlur,
  },
  wkTitle: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '700',
    color: C.slate,
    marginBottom: 10,
  },
  wkStats: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderRadius: 16,
    paddingVertical: 10,
    marginBottom: 12,
  },
  wkStatCell: { flex: 1, alignItems: 'center' },
  wkStatDiv: { borderLeftWidth: 1, borderLeftColor: C.hair },
  wkStatVal: {
    fontFamily: FONT,
    fontSize: 19,
    fontWeight: '700',
    color: C.ink,
    lineHeight: 24,
    fontVariant: ['tabular-nums'],
  },
  wkStatLabel: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.slate,
    fontWeight: '600',
  },
  wkGridRow: { flexDirection: 'row', gap: 4 },
  wkGutter: { width: 34, position: 'relative' },
  wkDow: {
    fontFamily: FONT,
    flex: 1,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '600',
    color: C.slate,
  },
  wkTime: {
    fontFamily: FONT,
    position: 'absolute',
    right: 5,
    fontSize: 9.5,
    color: C.faint,
    fontVariant: ['tabular-nums'],
  },
  wkCol: {
    flex: 1,
    height: MINI_H,
    backgroundColor: 'rgba(255,255,255,0.5)',
    borderRadius: 10,
    overflow: 'hidden',
    position: 'relative',
  },
  wkColToday: { backgroundColor: 'rgba(59,91,255,0.09)' },
  wkBar: {
    position: 'absolute',
    left: 3,
    right: 3,
    backgroundColor: 'rgba(59,91,255,0.75)',
    borderRadius: 3,
  },
  // 生活ブロックのミニバー: slate の淡色（通常予定より弱く）
  wkBarLife: { backgroundColor: 'rgba(90,100,117,0.28)' },
  // 週リスト行の色バー: 通常予定はカレンダー色、生活ブロックは無彩色
  evColorBar: { width: 3.5, borderRadius: 2, alignSelf: 'stretch' },
  // 生活ブロックの週リスト行: 全体を slate/faint に落とす
  evTimeLife: { color: C.faint },
  evTitleLife: { color: C.slate, fontWeight: '500' },
  evCalLife: { color: C.faint },
  wkTot: {
    fontFamily: FONT,
    flex: 1,
    textAlign: 'center',
    fontSize: 11.5,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  // ---- 週リスト（.cal-day / .cal-ev） ----
  dayBlock: {
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.line12,
  },
  dayHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  dayHeadText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
  },
  todayBadge: {
    backgroundColor: C.ink,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  todayBadgeText: {
    fontFamily: FONT,
    fontSize: 10.5,
    fontWeight: '500',
    color: '#fff',
  },
  noneText: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    paddingLeft: 98,
    paddingVertical: 2,
  },
  evRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 5,
  },
  evTime: {
    fontFamily: FONT,
    width: 86,
    fontSize: 12.5,
    fontWeight: '500',
    color: C.slate,
    fontVariant: ['tabular-nums'],
    lineHeight: 20,
  },
  evTitle: {
    fontFamily: FONT,
    fontSize: 14,
    fontWeight: '600',
    color: C.ink,
    lineHeight: 20,
  },
  evCal: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    marginTop: 1,
  },
  // ---- 時間割フルスクリーン（.ttfull） ----
  // Phase 8: 不透明・横余白なし（画面幅いっぱい）。地色はアプリのベース色。
  ttBackdrop: {
    flex: 1,
    backgroundColor: C.bg,
  },
  ttHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
  },
  ttHeadTitle: {
    fontFamily: FONT,
    fontSize: 17,
    fontWeight: '700',
    color: C.ink,
    marginRight: 'auto',
  },
  ttEventsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  ttEventsToggleLabel: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '600',
    color: C.slate,
  },
  ttEditHint: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.faint,
    paddingHorizontal: 14,
    paddingBottom: 4,
  },
  ttPanel: {
    flex: 1,
    backgroundColor: C.bg,
    overflow: 'hidden',
  },
});
