import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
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
import Svg, { Circle } from 'react-native-svg';
import { ApiError, FetchFailure, StatsResponse } from '../lib/api';
import {
  fetchStatsWithCache,
  loadStatsCache,
  saveStatsCache,
  useAutoRefetchWhenCached,
} from '../lib/dataCache';
import { cacheNoticeText } from '../lib/dataCachePlan';
import { useAuth } from '../lib/AuthContext';
import { WEEK, addDays, fmtDurMin, mondayOf, pad, recordTodayJst } from '../lib/date';
import { C, FONT, common, glassBlur, glassShadow } from '../lib/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requestResync, useResyncHandler } from '../lib/resync';
import { createFetchGate } from '../lib/fetchGate';
import { useTabBarClearance } from '../lib/useTabBarClearance';
import { Seg } from './fields';
import { GlassFill } from './GlassFill';
import {
  WebPullRefreshIndicator,
  useWebPullToRefresh,
} from './PullToRefresh';
import RecordSheetExport from './RecordSheetExport';
import MockExamCard from './MockExamCard';
import { Flash, useFlash } from './ui';

type Period = 'week' | 'month' | 'all';
const PALETTE = [
  '#3B5BFF',
  '#0EA5A4',
  '#F59E0B',
  '#EF6C7A',
  '#8B7CF6',
  '#34B37A',
  '#E879A6',
  '#4EA8DE',
  '#B08968',
  '#64748B',
];

function shiftYm(ym: string, n: number): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) + n;
  const yy = y + Math.floor((m - 1) / 12);
  const mm = (((m - 1) % 12) + 12) % 12 + 1;
  return `${yy}-${pad(mm)}`;
}
function md(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
}
function dowOf(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

export default function StatsScreen() {
  const { signOut } = useAuth();
  const { width: winW } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const bottomClearance = useTabBarClearance(30);
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [err, setErr] = useState('');
  // Phase 52: キャッシュ表示中かどうか（案内文と自動再取得用）
  const [statsCachedAt, setStatsCachedAt] = useState<number | null>(null);
  const [statsFailure, setStatsFailure] = useState<FetchFailure | null>(null);
  const statsRef = useRef<StatsResponse | null>(null);
  const lastLoadAtRef = useRef(0);
  const [period, setPeriod] = useState<Period>('week');
  const [hmYm, setHmYm] = useState<string | null>(null);
  // 期間ページング（ユーザー指定で Web と意図的に差分）: 表示中の週/月のアンカー。
  // null = 今週/今月。
  const [weekAnchor, setWeekAnchor] = useState<string | null>(null);
  const [monthAnchor, setMonthAnchor] = useState<string | null>(null);
  // Phase 17: PC で教材別カードの高さを学習カレンダーに揃う範囲に収める
  // ため、カレンダーウィジェットの実高さを onLayout で測る
  const [hmH, setHmH] = useState(0);
  // Phase 20: 学習記録表（学校提出様式）の画像書き出し
  const [showExport, setShowExport] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, flash] = useFlash();

  const applyStats = useCallback((j: StatsResponse) => {
    statsRef.current = j;
    setStats(j);
  }, []);

  const fetchGateRef = useRef(createFetchGate());
  const load = useCallback(async (): Promise<boolean> => {
    const generation = fetchGateRef.current.begin();
    // Phase 52: 表示が無いときはまずキャッシュを出してから取り直す
    // （スピナーのまま待たせない。取得できれば差し替わる）
    if (!statsRef.current) {
      const c = await loadStatsCache();
      if (c) applyStats(c.payload);
    }
    try {
      const r = await fetchStatsWithCache();
      if (!fetchGateRef.current.isCurrent(generation)) return false;
      lastLoadAtRef.current = Date.now();
      if (r.fromCache) {
        if (!statsRef.current) applyStats(r.data);
        setStatsCachedAt(r.cachedAt);
        setStatsFailure(r.failure);
        setErr('');
        return false;
      }
      applyStats(r.data);
      setStatsCachedAt(null);
      setStatsFailure(null);
      setErr('');
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
        return false;
      }
      if (!statsRef.current) setErr('統計を読み込めませんでした');
      return false;
    }
  }, [signOut, applyStats]);

  // キャッシュ表示中は手動再読み込みなしで自動再取得する
  useAutoRefetchWhenCached(statsCachedAt != null, load);

  // タブに戻ってきたとき、古ければ取り直す（キャッシュ表示中は即時）
  useFocusEffect(
    useCallback(() => {
      if (statsCachedAt != null || Date.now() - lastLoadAtRef.current > 60000) {
        void load();
      }
    }, [statsCachedAt, load])
  );

  // Phase 42: 引っ張り再同期と設定の「すべて再同期」の受け口
  useResyncHandler(
    'stats',
    useCallback(
      async (payload) => {
        if (payload.stats) {
          applyStats(payload.stats);
          void saveStatsCache(payload.stats);
          setStatsCachedAt(null);
          setStatsFailure(null);
          setErr('');
          return;
        }
        if (!(await load())) throw new Error('統計の再同期に失敗しました');
      },
      [load, applyStats]
    )
  );
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await requestResync('stats');
    } catch {
      flash('再同期に失敗しました');
    } finally {
      setRefreshing(false);
    }
  }, [flash]);
  const webPull = useWebPullToRefresh(onRefresh, refreshing);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const view = useMemo(() => {
    if (!stats) return null;
    const today = stats.today || recordTodayJst();
    const days = stats.days;
    const byDate = new Map(days.map((d) => [d.date, d]));
    const ymNow = today.slice(0, 7);
    const mon = weekAnchor || mondayOf(today);
    const ymP = monthAnchor || ymNow;
    const inPeriod = (date: string) =>
      period === 'week'
        ? date >= mon && date <= addDays(mon, 6)
        : period === 'month'
          ? date.slice(0, 7) === ymP
          : true;
    const pDays = days.filter((d) => inPeriod(d.date));
    const pTotal = pDays.reduce((a, d) => a + d.total, 0);
    const pCount = pDays.reduce((a, d) => a + d.count, 0);
    const pStudy = pDays.filter((d) => d.total > 0).length;
    const isCurWeek = mon === mondayOf(today);
    const isCurMonth = ymP === ymNow;
    // 今週のときだけ Web と同じ「今日の学習時間」。ページングで他の週/月を
    // 見ているときは、その期間の合計を出す（表示期間で再集計）
    const heroLabel =
      period === 'week'
        ? isCurWeek
          ? '今日の学習時間'
          : '週の学習時間'
        : period === 'month'
          ? isCurMonth
            ? '今月の学習時間'
            : `${Number(ymP.slice(0, 4))}年${Number(ymP.slice(5, 7))}月の学習時間`
          : '総学習時間';
    const heroVal =
      period === 'week' && isCurWeek ? byDate.get(today)?.total || 0 : pTotal;

    type Bar = { key: string; label: string; total: number; today: boolean };
    const bars: Bar[] = [];
    if (period === 'week') {
      for (let i = 0; i < 7; i++) {
        const dt = addDays(mon, i);
        bars.push({
          key: dt,
          label: `${md(dt)}${WEEK[dowOf(dt)]}`,
          total: byDate.get(dt)?.total || 0,
          today: dt === today,
        });
      }
    } else if (period === 'month') {
      const first = ymP + '-01';
      const lastDay = new Date(
        Number(ymP.slice(0, 4)),
        Number(ymP.slice(5, 7)),
        0
      ).getDate();
      const last = `${ymP}-${pad(lastDay)}`;
      let ws = mondayOf(first);
      while (ws <= last) {
        let t = 0;
        for (let i = 0; i < 7; i++) {
          const dt = addDays(ws, i);
          if (dt.slice(0, 7) === ymP) t += byDate.get(dt)?.total || 0;
        }
        bars.push({
          key: ws,
          label: `${md(ws)}〜`,
          total: t,
          today: today >= ws && today <= addDays(ws, 6),
        });
        ws = addDays(ws, 7);
      }
    } else {
      const firstYm = days.length ? days[0].date.slice(0, 7) : ymNow;
      let cur = firstYm;
      while (cur <= ymNow) {
        const t = days
          .filter((d) => d.date.slice(0, 7) === cur)
          .reduce((a, d) => a + d.total, 0);
        bars.push({
          key: cur,
          label: `${Number(cur.slice(5, 7))}月`,
          total: t,
          today: cur === ymNow,
        });
        cur = shiftYm(cur, 1);
      }
    }
    const maxBar = Math.max(60, ...bars.map((b) => b.total));

    const matMap = new Map<string, number>();
    for (const d of pDays) {
      for (const [k, v] of Object.entries(d.by || {})) {
        matMap.set(k, (matMap.get(k) || 0) + v);
      }
    }
    const mats = [...matMap.entries()]
      .map(([name, min]) => ({ name, min }))
      .filter((m) => m.min > 0)
      .sort((a, b) => b.min - a.min);
    let acc = 0;
    const segs = mats.map((m, i) => {
      const frac = pTotal > 0 ? m.min / pTotal : 0;
      const seg = {
        ...m,
        frac,
        off: acc,
        color: m.name === '未判定' ? '#B6BEC9' : PALETTE[i % PALETTE.length],
      };
      acc += frac;
      return seg;
    });

    const hm = hmYm || ymNow;
    const hmCount = new Date(
      Number(hm.slice(0, 4)),
      Number(hm.slice(5, 7)),
      0
    ).getDate();
    const hmLead = (dowOf(hm + '-01') + 6) % 7; // 月曜始まり（Phase 8: ユーザー決定）
    const hmMax = Math.max(
      60,
      ...days.filter((d) => d.date.slice(0, 7) === hm).map((d) => d.total)
    );
    const earliestYm = days.length ? days[0].date.slice(0, 7) : ymNow;
    const earliestMon = days.length ? mondayOf(days[0].date) : mondayOf(today);
    const rangeLabel =
      period === 'week'
        ? `${md(mon)}〜${md(addDays(mon, 6))}`
        : period === 'month'
          ? `${Number(ymP.slice(0, 4))}年${Number(ymP.slice(5, 7))}月`
          : '';
    const canPrev =
      period === 'week' ? mon > earliestMon : period === 'month' ? ymP > earliestYm : false;
    const canNext =
      period === 'week' ? !isCurWeek : period === 'month' ? !isCurMonth : false;
    const isCurrent = period === 'week' ? isCurWeek : isCurMonth;
    return {
      today,
      ymNow,
      byDate,
      pTotal,
      pCount,
      pStudy,
      heroLabel,
      heroVal,
      bars,
      maxBar,
      segs,
      hm,
      hmCount,
      hmLead,
      hmMax,
      earliestYm,
      mon,
      ymP,
      rangeLabel,
      canPrev,
      canNext,
      isCurrent,
      recent: stats.recent || [],
    };
  }, [stats, period, hmYm, weekAnchor, monthAnchor]);

  if (!stats || !view) {
    return (
      <View style={[common.screen, styles.center]}>
        {err ? (
          <>
            <Text style={styles.errText}>{err}</Text>
            <Pressable style={[common.primaryBtn, { paddingHorizontal: 28 }]} onPress={load}>
              <Text style={common.primaryBtnText}>再読み込み</Text>
            </Pressable>
          </>
        ) : (
          <ActivityIndicator color={C.blue} size="large" />
        )}
      </View>
    );
  }

  const CIRC = 2 * Math.PI * 48;
  const heroH = Math.floor(view.heroVal / 60);
  const heroM = view.heroVal % 60;
  const wide = winW >= 820;
  // Phase 17: 教材別リストの表示上限。カードの高さ（= タイトル + 余白 67px
  // + リスト）がカレンダーの実高さに揃うよう逆算する。未計測時は 300。
  const listMaxH = hmH > 0 ? Math.max(104, hmH - 67) : 300;

  // 期間ページング（週/月のみ。全期間は移動なし）
  const pagePeriod = (dir: number) => {
    if (period === 'week') setWeekAnchor(addDays(view.mon, dir * 7));
    else if (period === 'month') setMonthAnchor(shiftYm(view.ymP, dir));
  };
  const backToCurrent = () => {
    if (period === 'week') setWeekAnchor(null);
    else if (period === 'month') setMonthAnchor(null);
  };

  const heatmapWidget = (
        <View
          style={[styles.widget, wide && styles.widgetInGrid]}
          onLayout={(e) => setHmH(e.nativeEvent.layout.height)}
        >
          <GlassFill radius={26} />
          <View style={styles.hmHead}>
            <Text style={styles.h3}>学習カレンダー</Text>
            <View style={styles.hmNav}>
              <Pressable
                style={[styles.navBtn, view.hm <= view.earliestYm && { opacity: 0.35 }]}
                disabled={view.hm <= view.earliestYm}
                onPress={() => setHmYm(shiftYm(view.hm, -1))}
                hitSlop={8}
              >
                <Text style={styles.navBtnText}>‹</Text>
              </Pressable>
              <Text style={styles.hmRange}>
                {Number(view.hm.slice(0, 4))}年{Number(view.hm.slice(5, 7))}月
              </Text>
              <Pressable
                style={[styles.navBtn, view.hm >= view.ymNow && { opacity: 0.35 }]}
                disabled={view.hm >= view.ymNow}
                onPress={() => setHmYm(shiftYm(view.hm, 1))}
                hitSlop={8}
              >
                <Text style={styles.navBtnText}>›</Text>
              </Pressable>
            </View>
          </View>
          <View style={styles.hmGrid}>
            <View style={styles.hmRow}>
              {['月', '火', '水', '木', '金', '土', '日'].map((w, i) => (
                <Text
                  key={w}
                  style={[
                    styles.hmDow,
                    i === 5 && { color: C.blue },
                    i === 6 && { color: C.red },
                  ]}
                >
                  {w}
                </Text>
              ))}
            </View>
            {Array.from(
              {
                length: Math.ceil((view.hmLead + view.hmCount) / 7),
              },
              (_, r) => (
                <View key={'r' + r} style={styles.hmRow}>
                  {Array.from({ length: 7 }, (_, c) => {
                    const idx = r * 7 + c;
                    const day = idx - view.hmLead + 1;
                    if (day < 1 || day > view.hmCount) {
                      return (
                        <View key={'b' + idx} style={styles.hmCellWrap}>
                          <View style={styles.hmCellBlank} />
                        </View>
                      );
                    }
                    const dt = `${view.hm}-${pad(day)}`;
                    const min = view.byDate.get(dt)?.total || 0;
                    const a = min > 0 ? 0.16 + 0.68 * (min / view.hmMax) : 0;
                    const isToday = dt === view.today;
                    return (
                      <View key={dt} style={styles.hmCellWrap}>
                        <View
                          style={[
                            styles.hmCellBox,
                            min > 0 && { backgroundColor: `rgba(59,91,255,${a.toFixed(2)})` },
                            isToday && styles.hmToday,
                          ]}
                        >
                          <Text style={[styles.hmDay, a > 0.55 && { color: '#fff' }]}>
                            {day}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )
            )}
          </View>
          <View style={styles.hmLegend}>
            <Text style={styles.hmLegendText}>少</Text>
            {[0.14, 0.32, 0.5, 0.68, 0.84].map((a) => (
              <View
                key={a}
                style={[styles.hmSw, { backgroundColor: `rgba(59,91,255,${a})` }]}
              />
            ))}
            <Text style={styles.hmLegendText}>多</Text>
          </View>
        </View>

  );
  const renderRecent = (inGrid: boolean) => (
        // Phase 15: PC 幅ではグリッド行の下に全幅で置いたが、Phase 17 で
        // 左列（教材別バランスの下）に積む形へ変更（ユーザー承認済み）。
        // スマホは従来どおり全幅・最後尾。
        <View style={[styles.widget, inGrid && styles.widgetInGrid]}>
          <GlassFill radius={26} />
          <Text style={styles.h3}>最近のセッション</Text>
          {view.recent.length === 0 ? (
            <Text style={styles.empty}>まだ学習記録がありません</Text>
          ) : (
            view.recent.map((r, i) => (
              <View key={i} style={styles.sessRow}>
                <Text style={styles.sessDate}>
                  {md(r.date)}（{WEEK[dowOf(r.date)]}）
                </Text>
                <Text style={styles.sessName} numberOfLines={1}>
                  {r.mat ? `${r.mat} | ${r.name}` : r.name}
                </Text>
                <Text style={styles.sessMin}>{fmtDurMin(r.min)}</Text>
              </View>
            ))
          )}
        </View>

  );
  const donutWidget = (
        // Phase 11（項目5）: グリッド外（スマホ/全幅）では widgetInGrid
        // （グリッド列用: 左右/下マージン0）を付けない。Phase 9 の並び替えで
        // グリッドの外へ出たのにこの指定が残り余白がズレていた。
        // Phase 11（項目6）の上限 560 + 中央寄せは「これだけ小さい島」に
        // なり不自然との指摘で Phase 15 で廃止。Phase 15（ユーザー案）:
        // PC 幅では学習カレンダーと横並びの2カラムに入り、2つ合わせて
        // 他セクションと同じ全幅を使う。カラム内はドーナツ（104px）+
        // 占有率バー付き1カラムリストで、色チップ・教材名・時間・割合の
        // 対応を近接させる。スマホ幅は従来どおり全幅の縦積み。
        <View style={[styles.widget, wide && styles.widgetInGrid]}>
          <GlassFill radius={26} />
          <Text style={styles.h3}>教材別バランス</Text>
          {view.segs.length === 0 ? (
            <Text style={styles.empty}>この期間の記録はありません</Text>
          ) : (
            <View
              style={[
                styles.donutWrap,
                winW < 560 && { flexDirection: 'column', alignItems: 'stretch' },
              ]}
            >
              <View style={[styles.donutBox, winW < 560 && { alignSelf: 'center' }]}>
                <Svg width={104} height={104} viewBox="0 0 120 120">
                  <Circle
                    cx={60}
                    cy={60}
                    r={48}
                    fill="none"
                    stroke="rgba(100,116,139,0.12)"
                    strokeWidth={16}
                  />
                  {view.segs.map((sg) => (
                    <Circle
                      key={sg.name}
                      cx={60}
                      cy={60}
                      r={48}
                      fill="none"
                      stroke={sg.color}
                      strokeWidth={16}
                      strokeDasharray={`${Math.max(0, sg.frac * CIRC - 2)} ${CIRC}`}
                      strokeDashoffset={-sg.off * CIRC}
                      transform="rotate(-90 60 60)"
                    />
                  ))}
                </Svg>
                <View style={styles.donutCenter}>
                  <Text style={styles.donutNum}>
                    {heroH && heroM
                      ? `${Math.floor(view.pTotal / 60)}時間\n${view.pTotal % 60}分`
                      : fmtDurMin(view.pTotal)}
                  </Text>
                  <Text style={styles.donutLabel}>合計</Text>
                </View>
              </View>
              {wide ? (
                // Phase 17: 教材別カラム内のリスト。全件表示が原則で、
                // カードの高さがカレンダーに揃う範囲を超える分はリスト
                // 部分だけが縦スクロールする（ドーナツとタイトルは固定）。
                // 行（色チップ+教材名+時間+割合）の直下に占有率バーを
                // 置いて対応関係を維持する。
                <ScrollView
                  style={[styles.balGridWide, { maxHeight: listMaxH }]}
                  showsVerticalScrollIndicator
                  nestedScrollEnabled
                >
                  {view.segs.map((sg) => (
                    <View key={sg.name} style={[styles.balCellWide, styles.balCellFull]}>
                      <View style={styles.balRow}>
                        <View style={[styles.balDot, { backgroundColor: sg.color }]} />
                        <Text style={styles.balName} numberOfLines={1}>
                          {sg.name}
                        </Text>
                        <Text style={styles.balMin}>{fmtDurMin(sg.min)}</Text>
                        <Text style={styles.balPct}>{Math.round(sg.frac * 100)}%</Text>
                      </View>
                      <View style={styles.balTrack}>
                        <View
                          style={[
                            styles.balFill,
                            {
                              width: `${Math.max(3, sg.frac * 100)}%`,
                              backgroundColor: sg.color,
                            },
                          ]}
                        />
                      </View>
                    </View>
                  ))}
                </ScrollView>
              ) : (
                <View style={{ flex: 1 }}>
                  {view.segs.map((sg) => (
                    <View key={sg.name} style={styles.balRow}>
                      <View style={[styles.balDot, { backgroundColor: sg.color }]} />
                      <Text style={styles.balName} numberOfLines={1}>
                        {sg.name}
                      </Text>
                      <Text style={styles.balMin}>{fmtDurMin(sg.min)}</Text>
                      <Text style={styles.balPct}>{Math.round(sg.frac * 100)}%</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}
        </View>
  );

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
        <View style={styles.head}>
          <Text style={styles.title}>学習統計</Text>
          <Seg
            value={period}
            variant="stats"
            options={[
              ['week', '週'],
              ['month', '月'],
              ['all', '全期間'],
            ]}
            onChange={(v) => setPeriod(v)}
          />
        </View>

        {/* Phase 52: キャッシュ表示中の案内（取得できれば自動で消える） */}
        {statsCachedAt != null && (
          <View style={styles.cacheNotice}>
            <Text style={styles.cacheNoticeText}>
              {cacheNoticeText(statsCachedAt, view.today, statsFailure)}
            </Text>
          </View>
        )}

        {/* 期間ページング（ユーザー指定: 週/月は ‹ › で前後へ移動できる） */}
        {period !== 'all' && (
          <View style={styles.periodNav}>
            <Pressable
              style={[styles.navBtn, !view.canPrev && { opacity: 0.35 }]}
              disabled={!view.canPrev}
              onPress={() => pagePeriod(-1)}
              hitSlop={8}
              accessibilityLabel="前の期間"
            >
              <Text style={styles.navBtnText}>‹</Text>
            </Pressable>
            <Text style={styles.periodRange}>{view.rangeLabel}</Text>
            <Pressable
              style={[styles.navBtn, !view.canNext && { opacity: 0.35 }]}
              disabled={!view.canNext}
              onPress={() => pagePeriod(1)}
              hitSlop={8}
              accessibilityLabel="次の期間"
            >
              <Text style={styles.navBtnText}>›</Text>
            </Pressable>
            {!view.isCurrent && (
              <Pressable style={styles.currentBtn} onPress={backToCurrent} hitSlop={8}>
                <Text style={styles.currentBtnText}>
                  {period === 'week' ? '今週に戻す' : '今月に戻す'}
                </Text>
              </Pressable>
            )}
          </View>
        )}

        {/* Phase 20: 学習記録表の画像書き出しへの導線 */}
        <View style={styles.exportRow}>
          <Pressable
            style={styles.exportBtn}
            onPress={() => setShowExport(true)}
            hitSlop={8}
          >
            <Text style={styles.exportBtnText}>学習記録を画像で書き出し</Text>
          </Pressable>
        </View>

        {/* ヒーロー */}
        <View style={styles.widget}>
          <GlassFill radius={26} />
          <Text style={styles.heroLabel}>{view.heroLabel}</Text>
          <Text style={styles.heroNum}>{fmtDurMin(view.heroVal) || '0分'}</Text>
          <View style={styles.bars}>
            {view.bars.map((b) => (
              <View key={b.key} style={styles.barCol}>
                <Text style={styles.barVal}>
                  {b.total > 0 ? `${Math.round(b.total / 6) / 10}h` : ''}
                </Text>
                <View
                  style={[
                    styles.bar,
                    { height: Math.max(3, (b.total / view.maxBar) * 74) },
                    b.today && styles.barToday,
                  ]}
                />
                <Text style={styles.barLabel}>{b.label}</Text>
              </View>
            ))}
          </View>
          <View style={styles.strip}>
            <HeroCell num={`${view.pCount}件`} label="セッション" first />
            <HeroCell num={`${view.pStudy}日`} label="記録日数" />
            <HeroCell
              num={fmtDurMin(view.pCount > 0 ? Math.round(view.pTotal / view.pCount) : 0) || '0分'}
              label="平均/回"
            />
            <HeroCell
              num={fmtDurMin(view.pStudy > 0 ? Math.round(view.pTotal / view.pStudy) : 0) || '0分'}
              label="1日平均"
            />
          </View>
        </View>

        {wide ? (
          <>
            {/* Phase 17（ユーザー承認 2026-12-04 23:56）: 左列に教材別
                バランス＋最近のセッションを自然な高さで積み、右列に学習
                カレンダー単独。Phase 15 の「教材別｜カレンダー横並び＋
                セッション全幅」は、教材別カードが短く下に空白が残るため
                差し替え。引き伸ばしや中身の分散配置はしない */}
            <View style={styles.gridRow}>
              <View style={styles.gridCol}>
                {donutWidget}
                {renderRecent(true)}
              </View>
              <View style={styles.gridCol}>{heatmapWidget}</View>
            </View>
            <MockExamCard onToast={flash} />
          </>
        ) : (
          <>
            {/* Phase 9: 教材別バランスを上から2番目（ヒーローの直後）へ移動 */}
            {donutWidget}
            {heatmapWidget}
            {renderRecent(false)}
            <MockExamCard onToast={flash} />
          </>
        )}
      </ScrollView>
      <WebPullRefreshIndicator
        refreshing={refreshing}
        pullDistance={webPull.pullDistance}
        top={insets.top}
      />
      <Flash toast={toast} />
      <RecordSheetExport
        visible={showExport}
        onClose={() => setShowExport(false)}
        stats={stats}
      />
    </View>
  );
}

function HeroCell({
  num,
  label,
  first,
}: {
  num: string;
  label: string;
  first?: boolean;
}) {
  return (
    <View style={[styles.heroCell, !first && styles.heroCellDiv]}>
      <Text style={styles.heroCellNum}>{num}</Text>
      <Text style={styles.heroCellLabel}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center', gap: 14 },
  errText: { fontFamily: FONT, color: C.red, fontSize: 14 },
  cacheNotice: {
    marginHorizontal: 14,
    marginBottom: 14,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
  },
  cacheNoticeText: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    lineHeight: 18,
  },
  // .stats-head
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    marginBottom: 14,
  },
  title: { fontFamily: FONT, fontSize: 17, fontWeight: '700', color: C.ink },
  // .stat-widget
  widget: {
    backgroundColor: C.glass,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 26,
    paddingVertical: 18,
    paddingHorizontal: 20,
    marginHorizontal: 14,
    marginBottom: 18,
    ...glassShadow,
    ...glassBlur,
  },
  h3: {
    fontFamily: FONT,
    fontSize: 14.5,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 10,
  },
  heroLabel: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    fontWeight: '600',
  },
  heroNum: {
    fontFamily: FONT,
    fontSize: 34,
    fontWeight: '700',
    color: C.ink,
    letterSpacing: -0.34,
    marginTop: 2,
    marginBottom: 10,
    fontVariant: ['tabular-nums'],
  },
  bars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 4,
    marginTop: 2,
  },
  barCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
  barVal: {
    fontFamily: FONT,
    fontSize: 9.5,
    color: C.slate,
    height: 13,
    fontVariant: ['tabular-nums'],
  },
  bar: {
    width: '70%',
    maxWidth: 26,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
    borderBottomLeftRadius: 3,
    borderBottomRightRadius: 3,
    backgroundColor: 'rgba(100,116,139,0.35)',
  },
  barToday: { backgroundColor: C.blue },
  barLabel: { fontFamily: FONT, fontSize: 9.5, color: C.slate },
  strip: {
    flexDirection: 'row',
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: C.line12,
  },
  heroCell: { flex: 1, minWidth: 0 },
  heroCellDiv: {
    borderLeftWidth: 1,
    borderLeftColor: C.line12,
    paddingLeft: 12,
  },
  heroCellNum: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
  },
  heroCellLabel: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.slate,
    marginTop: 1,
  },
  // 期間ページング行
  periodNav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    marginBottom: 14,
  },
  periodRange: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  currentBtn: {
    height: 28,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 4,
  },
  currentBtnText: { fontFamily: FONT, fontSize: 12, color: C.ink },
  // Phase 20: 画像書き出し導線（期間ナビの下・右寄せのピルボタン）
  exportRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: 14,
    marginBottom: 14,
  },
  exportBtn: {
    height: 30,
    paddingHorizontal: 14,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  exportBtnText: { fontFamily: FONT, fontSize: 12.5, color: C.ink },
  // PC 2カラムグリッド（Web の .stats-grid）
  gridRow: {
    flexDirection: 'row',
    gap: 18,
    paddingHorizontal: 14,
    alignItems: 'flex-start',
    marginBottom: 18,
  },
  gridCol: { flex: 1, gap: 18, minWidth: 0 },
  widgetInGrid: { marginHorizontal: 0, marginBottom: 0 },
  hmHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  hmNav: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  navBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navBtnText: {
    fontFamily: FONT,
    fontSize: 16,
    color: C.ink,
    lineHeight: 18,
  },
  hmRange: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  hmGrid: { marginTop: 10 },
  hmRow: { flexDirection: 'row' },
  hmDow: {
    fontFamily: FONT,
    flex: 1,
    textAlign: 'center',
    fontSize: 10.5,
    fontWeight: '600',
    color: C.slate,
  },
  hmCellWrap: { flex: 1, padding: 2 },
  hmCellBlank: { aspectRatio: 1 },
  hmCellBox: {
    aspectRatio: 1,
    borderRadius: 8,
    backgroundColor: 'rgba(100,116,139,0.07)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hmToday: { borderWidth: 2, borderColor: C.ink },
  hmDay: {
    fontFamily: FONT,
    fontSize: 10.5,
    fontWeight: '600',
    color: C.ink,
  },
  hmLegend: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
    marginTop: 10,
  },
  hmLegendText: { fontFamily: FONT, fontSize: 10.5, color: C.slate },
  hmSw: { width: 12, height: 12, borderRadius: 4 },
  sessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 7,
  },
  sessDate: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    width: 66,
    flexShrink: 0,
  },
  sessName: {
    fontFamily: FONT,
    flex: 1,
    fontSize: 13,
    color: C.ink,
    fontWeight: '600',
  },
  sessMin: { fontFamily: FONT, fontSize: 12.5, color: C.ink },
  empty: {
    fontFamily: FONT,
    fontSize: 13.5,
    color: C.slate,
    paddingVertical: 16,
    lineHeight: 24,
  },
  donutWrap: { flexDirection: 'row', gap: 16, alignItems: 'center' },
  donutBox: { width: 104, height: 104, alignItems: 'center', justifyContent: 'center' },
  donutCenter: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  donutNum: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '700',
    color: C.ink,
    textAlign: 'center',
    lineHeight: 18,
  },
  donutLabel: { fontFamily: FONT, fontSize: 10.5, color: C.slate },
  balRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 5,
  },
  balDot: { width: 9, height: 9, borderRadius: 3 },
  balName: {
    fontFamily: FONT,
    flex: 1,
    fontSize: 13,
    color: C.ink,
    fontWeight: '600',
  },
  balMin: { fontFamily: FONT, fontSize: 12.5, color: C.ink },
  balPct: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    width: 38,
    textAlign: 'right',
  },
  // Phase 15→17: PC 幅の教材リスト（1カラム + 占有率バー、Phase 17 で
  // リスト部分のみ内部スクロールする ScrollView に変更）
  balGridWide: { flex: 1 },
  balCellWide: { marginBottom: 8 },
  balCellFull: { width: '100%' },
  balTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(100,116,139,0.12)',
    marginTop: 2,
    marginLeft: 17,
    overflow: 'hidden',
  },
  balFill: { height: 5, borderRadius: 3 },
});
