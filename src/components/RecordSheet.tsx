import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { DashTask, RecordSheetDay, StatsDay } from '../lib/api';
import { WEEK, addDays, parseYmd } from '../lib/date';

/**
 * 学習記録表（学校提出様式）のシート描画とデータ組み立て。
 *
 * 様式の出典: 学校の学習記録表（study-record-plan.md §3）と、それを実装した
 * 学習記録DB（1日1行）の列構成。
 *   表の列（様式どおり）: 月日 / 曜 / 部活動・習い事などの予定 / 今日すること /
 *                         学習時間 / 1日の振り返り / 起床 / 就寝
 *   冒頭: 1週間の目標 / 1週間の目標学習時間（様式にあるがデータ源が無いため空欄＝手書き欄）
 *   末尾: 1週間の振り返り（同上・空欄）/ 1週間の合計学習時間
 *   DB 独自の列（締切のもの / タイムライン / 振り返りメモ）は表の下に「補足」として出す。
 * 学習時間は様式・DB とも「h（小数1桁）」表記。数値の正は統計タブと同じ
 * /api/stats の実測分で、DB の学習時間（h）は使わない（統計と必ず一致させるため）。
 */

export interface SheetRow {
  date: string;
  md: string;
  dow: string;
  plan: string;
  tasks: string;
  minutes: number;
  reflection: string;
  wake: string;
  sleep: string;
  deadlines: string;
  timeline: string;
  memo: string;
}

/** 分 → 様式の学習時間表記（例: 2.1h）。0分は 0h */
export function fmtSheetHours(min: number): string {
  return `${(Math.round(min) / 60).toFixed(1)}h`;
}

function taskDisplayName(t: DashTask): string {
  return t.material && !t.title.startsWith(t.material)
    ? `${t.material} ${t.title}`
    : t.title;
}

/**
 * 1日分の行を組み立てる。
 * - 今日すること / 締切のもの / 振り返り: 学習記録DBの保存値を優先し、
 *   空ならタスクDB（/api/month）から様式のルールで導出する。
 *   振り返りの判定（study-record-plan.md）: 実施日アイテム全部済=○、一部=△、
 *   なし=×、実施日アイテムが無い日は空欄。
 * - 予定 / タイムライン / 起床 / 就寝 / 振り返りメモ: DB の保存値のみ（他に源が無い）。
 */
export function buildSheetRows(
  from: string,
  to: string,
  sheetDays: RecordSheetDay[],
  statsByDate: Map<string, StatsDay>,
  monthTasks: DashTask[],
  monthKadai: DashTask[]
): SheetRow[] {
  const byDate = new Map(sheetDays.map((d) => [d.date, d]));
  const rows: SheetRow[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const sd = byDate.get(d);
    const dt = parseYmd(d);
    const dayTasks = monthTasks.filter((t) => t.date === d);

    let tasks = (sd?.tasks || '').trim();
    if (!tasks) {
      tasks = dayTasks
        .map((t) => (t.done ? `${taskDisplayName(t)} ✓` : taskDisplayName(t)))
        .join(' / ');
    }
    let deadlines = (sd?.deadlines || '').trim();
    if (!deadlines) {
      const due = [...monthTasks, ...monthKadai].filter(
        (t) => (t.due || '').slice(0, 10) === d
      );
      deadlines = [...new Set(due.map((t) => t.title))].join('、');
    }
    let reflection = (sd?.reflection || '').trim();
    if (!reflection && dayTasks.length > 0) {
      const done = dayTasks.filter((t) => t.done).length;
      reflection = done === dayTasks.length ? '○' : done > 0 ? '△' : '×';
    }
    rows.push({
      date: d,
      md: `${dt.getMonth() + 1}/${dt.getDate()}`,
      dow: (sd?.dow || '').trim() || WEEK[dt.getDay()],
      plan: (sd?.plan || '').trim(),
      tasks,
      minutes: statsByDate.get(d)?.total || 0,
      reflection,
      wake: (sd?.wake || '').trim(),
      sleep: (sd?.sleep || '').trim(),
      deadlines,
      timeline: (sd?.timeline || '').trim(),
      memo: (sd?.memo || '').trim(),
    });
  }
  return rows;
}

const COLS: { key: string; label: string; w?: number; flex?: boolean }[] = [
  { key: 'md', label: '月日', w: 48 },
  { key: 'dow', label: '曜', w: 30 },
  { key: 'plan', label: '部活動・習い事などの予定', w: 148 },
  { key: 'tasks', label: '今日すること', flex: true },
  { key: 'hours', label: '学習時間', w: 60 },
  { key: 'reflection', label: '1日の振り返り', w: 58 },
  { key: 'wake', label: '起床', w: 52 },
  { key: 'sleep', label: '就寝', w: 52 },
];

export const SHEET_WIDTH = 780;

export function RecordSheetView({
  rangeLabel,
  weekly,
  rows,
}: {
  /** 例: 2026年12月7日（月）〜12月13日（日） */
  rangeLabel: string;
  /** 週様式（目標欄・週間フッターあり）か */
  weekly: boolean;
  rows: SheetRow[];
}) {
  const totalMin = rows.reduce((a, r) => a + r.minutes, 0);
  const extras = rows.filter((r) => r.deadlines || r.timeline || r.memo);
  const cellText = (r: SheetRow, key: string): string => {
    switch (key) {
      case 'md':
        return r.md;
      case 'dow':
        return r.dow;
      case 'plan':
        return r.plan;
      case 'tasks':
        return r.tasks;
      case 'hours':
        return fmtSheetHours(r.minutes);
      case 'reflection':
        return r.reflection;
      case 'wake':
        return r.wake;
      case 'sleep':
        return r.sleep;
      default:
        return '';
    }
  };
  return (
    <View style={styles.sheet}>
      <View style={styles.titleRow}>
        <Text style={styles.title}>学習記録表</Text>
        <Text style={styles.range}>{rangeLabel}</Text>
      </View>
      {weekly && (
        <View style={styles.dualRow}>
          <View style={styles.dualCell}>
            <Text style={styles.metaLabel}>1週間の目標：</Text>
            <View style={styles.blankLine} />
          </View>
          <View style={styles.dualCell}>
            <Text style={styles.metaLabel}>1週間の目標学習時間：</Text>
            <View style={styles.blankLine} />
          </View>
        </View>
      )}
      <View style={styles.table}>
        <View style={[styles.tr, styles.trHead]}>
          {COLS.map((c) => (
            <View
              key={c.key}
              style={[
                styles.td,
                c.w ? { width: c.w } : { flex: 1 },
                c.key === 'md' && styles.tdFirst,
              ]}
            >
              <Text style={styles.thText}>{c.label}</Text>
            </View>
          ))}
        </View>
        {rows.map((r) => (
          <View key={r.date} style={styles.tr}>
            {COLS.map((c) => (
              <View
                key={c.key}
                style={[
                  styles.td,
                  c.w ? { width: c.w } : { flex: 1 },
                  c.key === 'md' && styles.tdFirst,
                ]}
              >
                <Text
                  style={[
                    styles.tdText,
                    (c.key === 'hours' || c.key === 'reflection') &&
                      styles.tdCenter,
                  ]}
                >
                  {cellText(r, c.key)}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </View>
      {extras.length > 0 && (
        <View style={styles.extraBox}>
          <Text style={styles.extraHead}>補足</Text>
          {extras.map((r) => (
            <View key={r.date}>
              {r.deadlines ? (
                <Text style={styles.extraText}>
                  {r.md}（{r.dow}）締切のもの：{r.deadlines}
                </Text>
              ) : null}
              {r.timeline ? (
                <Text style={styles.extraText}>
                  {r.md}（{r.dow}）タイムライン：{r.timeline}
                </Text>
              ) : null}
              {r.memo ? (
                <Text style={styles.extraText}>
                  {r.md}（{r.dow}）振り返りメモ：{r.memo}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}
      {weekly ? (
        <View style={styles.footer}>
          <View style={styles.dualRow}>
            <View style={styles.dualCell}>
              <Text style={styles.metaLabel}>1週間の振り返り：</Text>
              <View style={styles.blankLine} />
            </View>
            <View style={styles.totalCell}>
              <Text style={styles.metaLabel}>1週間の合計学習時間：</Text>
              <Text style={styles.totalText}>{fmtSheetHours(totalMin)}</Text>
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.footer}>
          <Text style={styles.metaLabel}>
            学習時間：<Text style={styles.totalText}>{fmtSheetHours(totalMin)}</Text>
          </Text>
        </View>
      )}
      <Text style={styles.note}>
        ※ 学習時間はタイマーの実測をもとにしています
      </Text>
    </View>
  );
}

const INK = '#141820';
const LINE = '#B9C4D1';
const HEAD_BG = '#EDF1F5';

const styles = StyleSheet.create({
  sheet: {
    width: SHEET_WIDTH,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 30,
    paddingVertical: 28,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  title: { fontSize: 21, fontWeight: '700', color: INK, letterSpacing: 2 },
  range: { fontSize: 12.5, color: INK },
  dualRow: { flexDirection: 'row', gap: 24 },
  dualCell: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: 6 },
  totalCell: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  metaLabel: { fontSize: 12.5, color: INK, fontWeight: '600' },
  blankLine: {
    flex: 1,
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    height: 16,
  },
  table: {
    marginTop: 14,
    borderWidth: 1.2,
    borderColor: INK,
  },
  tr: {
    flexDirection: 'row',
    borderTopWidth: 0.6,
    borderTopColor: LINE,
    minHeight: 36,
  },
  trHead: { backgroundColor: HEAD_BG, borderTopWidth: 0, minHeight: 30 },
  td: {
    paddingHorizontal: 7,
    paddingVertical: 6,
    borderLeftWidth: 0.6,
    borderLeftColor: LINE,
    justifyContent: 'center',
  },
  tdFirst: { borderLeftWidth: 0 },
  thText: { fontSize: 11.5, fontWeight: '700', color: INK, textAlign: 'center' },
  tdText: { fontSize: 12.5, lineHeight: 18, color: INK },
  tdCenter: { textAlign: 'center' },
  extraBox: { marginTop: 14 },
  extraHead: { fontSize: 12.5, fontWeight: '700', color: INK, marginBottom: 4 },
  extraText: { fontSize: 12, lineHeight: 18, color: INK },
  footer: { marginTop: 16 },
  totalText: { fontSize: 13.5, fontWeight: '700', color: INK },
  note: { marginTop: 12, fontSize: 10, color: '#5A6B84' },
});
