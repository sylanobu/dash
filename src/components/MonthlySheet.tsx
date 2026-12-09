import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type {
  MonthlyOtherWeek,
  MonthlySheetResponse,
  MonthlySheetRow,
} from '../lib/api';
import { SHEET_WIDTH } from './RecordSheet';

/**
 * 一か月の学習計画表（学校提出様式、Phase 27）。
 * 原典は IMG_5038（オレンジ基調の紙様式）: 題字帯 → 年月/月間目標の
 * ヘッダ行 → 週でグループ化した表（週セルは縦結合）→ 月間合計。
 * 「名前」欄は置かない（週シートで「組・番・名前」を置かないとした
 * ユーザー決定 2026-12-05 の前例）。
 * 計画行は Notion の月間計画表DBが正で、実績時間・達成率は Worker が
 * 記録DBから計算した表示専用の値。計画の無い（週×科目）の実績は
 * supplementary 行として「（計画なし）」で補う。
 * 科目を解決できないセッション（課題・教材未判定）は、週ブロックの
 * 最下段に「その他（課題・未判定）」欄として実績のみを表示する
 * （Phase 32。従来はシート下部の注記だった）。月間合計の実績には
 * その他欄の分数も含まれる。
 */

const INK = '#141820';
const ORANGE_DARK = '#D96C00'; // 題字帯
const ORANGE = '#EE8B2D'; // 列見出し
const ORANGE_TEXT = '#C75B00'; // クリーム地の上のラベル文字
const CREAM = '#FDF3E0'; // ヘッダ行・合計行
const CREAM_ROW = '#FCF6E9'; // 週グループの淡色（偶数グループ）
const LINE = '#D8C096'; // 罫線（温かいグレー）
const FAINT = '#8A94A6';

function fmtH(h: number | null | undefined): string {
  if (h == null) return '';
  const v = Math.round(h * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function mdLabel(ymd: string): string {
  const [, m, d] = ymd.split('-').map(Number);
  return `${m}/${d}`;
}

interface WeekGroup {
  key: string;
  week: string;
  rows: MonthlySheetRow[];
}

function groupRows(rows: MonthlySheetRow[]): WeekGroup[] {
  const groups: WeekGroup[] = [];
  for (const r of rows) {
    const key = `${r.start}|${r.end}|${r.week}`;
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(r);
    else groups.push({ key, week: r.week, rows: [r] });
  }
  return groups;
}

export function MonthlySheetView({
  ym,
  goal,
  rows,
  totals,
  otherWeeks = [],
}: {
  ym: string;
  goal: string;
  rows: MonthlySheetRow[];
  totals: MonthlySheetResponse['totals'];
  otherWeeks?: MonthlyOtherWeek[];
}) {
  const [y, m] = ym.split('-').map(Number);
  const groups = groupRows(rows);
  return (
    <View style={styles.sheet} testID="monthly-sheet">
      {/* 題字帯 */}
      <View style={styles.titleBand}>
        <Text style={styles.titleText}>一か月の学習計画表</Text>
      </View>
      {/* ヘッダ行（年月 / 月間目標） */}
      <View style={styles.headRow}>
        <View style={[styles.headCell, styles.headYm]}>
          <Text style={styles.headLabel}>年　月</Text>
          <Text style={styles.headValue}>
            {y}年 {m}月
          </Text>
        </View>
        <View style={[styles.headCell, styles.headGoal]}>
          <Text style={styles.headLabel}>月間目標：</Text>
          <Text style={styles.headValue} testID="monthly-goal">
            {goal || ''}
          </Text>
        </View>
      </View>

      {/* 表 */}
      <View style={styles.table}>
        <View style={[styles.tr, styles.trHead]}>
          <View style={[styles.td, styles.cWeek, styles.tdFirst]}>
            <Text style={styles.thText}>週</Text>
          </View>
          <View style={[styles.td, styles.cRange]}>
            <Text style={styles.thText}>日付範囲</Text>
          </View>
          <View style={[styles.td, styles.cSubject]}>
            <Text style={styles.thText}>科目</Text>
          </View>
          <View style={[styles.td, styles.cContent]}>
            <Text style={styles.thText}>学習内容・目標</Text>
          </View>
          <View style={[styles.td, styles.cNum]}>
            <Text style={styles.thText}>目標時間(h)</Text>
          </View>
          <View style={[styles.td, styles.cNum]}>
            <Text style={styles.thText}>実績時間(h)</Text>
          </View>
          <View style={[styles.td, styles.cRate]}>
            <Text style={styles.thText}>達成率</Text>
          </View>
          <View style={[styles.td, styles.cRefl]}>
            <Text style={styles.thText}>振り返り</Text>
          </View>
        </View>

        {groups.map((g, gi) => {
          const other = otherWeeks.find(
            (w) =>
              g.rows.length > 0 &&
              w.start === g.rows[0].start &&
              w.end === g.rows[0].end &&
              w.otherMin > 0,
          );
          return (
          <View key={g.key} style={styles.group}>
            <View
              style={[
                styles.weekCell,
                gi % 2 === 0 ? styles.rowCream : styles.rowWhite,
              ]}
            >
              <Text style={styles.weekText}>{g.week}</Text>
            </View>
            <View style={styles.groupRows}>
              {g.rows.map((r, ri) => (
                <View
                  key={r.id || `supp-${r.start}-${r.subject}`}
                  testID={
                    r.supplementary
                      ? `monthly-row-supp-${r.start}-${r.subject}`
                      : `monthly-row-${r.id}`
                  }
                  style={[
                    styles.tr,
                    gi % 2 === 0 ? styles.rowCream : styles.rowWhite,
                    ri === g.rows.length - 1 && !other && styles.trGroupLast,
                  ]}
                >
                  <View style={[styles.td, styles.cRange, styles.tdFirstInGroup]}>
                    <Text style={styles.centerText}>
                      {mdLabel(r.start)}〜{mdLabel(r.end)}
                    </Text>
                  </View>
                  <View style={[styles.td, styles.cSubject]}>
                    <Text style={styles.centerText}>{r.subject}</Text>
                  </View>
                  <View style={[styles.td, styles.cContent]}>
                    {r.supplementary ? (
                      <Text style={styles.suppText}>（計画なし）</Text>
                    ) : (
                      <Text style={styles.contentText}>{r.content}</Text>
                    )}
                  </View>
                  <View style={[styles.td, styles.cNum]}>
                    <Text style={styles.centerText}>{fmtH(r.targetHours)}</Text>
                  </View>
                  <View style={[styles.td, styles.cNum]}>
                    <Text style={styles.centerText}>{fmtH(r.actualHours)}</Text>
                  </View>
                  <View style={[styles.td, styles.cRate]}>
                    <Text style={styles.centerText}>
                      {r.rate == null ? '' : `${r.rate}%`}
                    </Text>
                  </View>
                  <View style={[styles.td, styles.cRefl, styles.reflCell]}>
                    <Text style={styles.reflText}>{r.reflection}</Text>
                  </View>
                </View>
              ))}
              {/* その他（課題・未判定）欄: 週ブロックの最下段、実績のみ */}
              {other && (
                <View
                  testID={`monthly-row-other-${other.start}`}
                  style={[
                    styles.tr,
                    gi % 2 === 0 ? styles.rowCream : styles.rowWhite,
                    styles.trGroupLast,
                  ]}
                >
                  <View style={[styles.td, styles.cRange, styles.tdFirstInGroup]}>
                    <Text style={styles.centerText}>
                      {mdLabel(other.start)}〜{mdLabel(other.end)}
                    </Text>
                  </View>
                  <View style={[styles.td, styles.cSubject]}>
                    <Text style={styles.otherSubjectText}>
                      その他（課題・未判定）
                    </Text>
                  </View>
                  <View style={[styles.td, styles.cContent]} />
                  <View style={[styles.td, styles.cNum]} />
                  <View style={[styles.td, styles.cNum]}>
                    <Text style={styles.centerText}>
                      {fmtH(other.otherHours)}
                    </Text>
                  </View>
                  <View style={[styles.td, styles.cRate]} />
                  <View style={[styles.td, styles.cRefl]} />
                </View>
              )}
            </View>
          </View>
          );
        })}

        {/* 月間合計 */}
        <View style={[styles.tr, styles.trTotal]} testID="monthly-totals">
          <View style={[styles.td, styles.totalLabel, styles.tdFirst]}>
            <Text style={styles.totalLabelText}>月間合計</Text>
          </View>
          <View style={[styles.td, styles.cNum]}>
            <Text style={styles.totalNumText}>{fmtH(totals.targetHours)}</Text>
          </View>
          <View style={[styles.td, styles.cNum]}>
            <Text style={styles.totalNumText}>{fmtH(totals.actualHours)}</Text>
          </View>
          <View style={[styles.td, styles.cRate]}>
            <Text style={styles.totalNumText}>
              {totals.rate == null ? '' : `${totals.rate}%`}
            </Text>
          </View>
          <View style={[styles.td, styles.cRefl]}>
            <Text style={styles.totalNumText}>{''}</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    width: SHEET_WIDTH,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 36,
    paddingVertical: 30,
  },
  titleBand: {
    backgroundColor: ORANGE_DARK,
    paddingVertical: 14,
    alignItems: 'center',
    marginBottom: 0,
  },
  titleText: {
    fontSize: 26,
    fontWeight: '700',
    color: '#FFFFFF',
    letterSpacing: 5,
  },
  headRow: {
    flexDirection: 'row',
    backgroundColor: CREAM,
    borderWidth: 1,
    borderColor: LINE,
    borderTopWidth: 0,
    minHeight: 44,
  },
  headCell: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 10 },
  headYm: { flex: 1.1, borderRightWidth: 1, borderRightColor: LINE },
  headGoal: { flex: 2 },
  headLabel: { fontSize: 14, fontWeight: '700', color: ORANGE_TEXT },
  headValue: { fontSize: 14.5, color: INK, flexShrink: 1 },
  table: { borderWidth: 1, borderColor: LINE, borderTopWidth: 0 },
  tr: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    minHeight: 46,
  },
  trHead: { backgroundColor: ORANGE, minHeight: 40 },
  trGroupLast: { borderBottomWidth: 0 },
  trTotal: { backgroundColor: CREAM, borderBottomWidth: 0, minHeight: 48 },
  group: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: LINE },
  groupRows: { flex: 1 },
  weekCell: {
    width: 92,
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
    borderRightColor: LINE,
  },
  weekText: { fontSize: 14.5, fontWeight: '600', color: INK },
  rowCream: { backgroundColor: CREAM_ROW },
  rowWhite: { backgroundColor: '#FFFFFF' },
  td: {
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRightWidth: 1,
    borderRightColor: LINE,
  },
  tdFirst: { borderRightWidth: 1 },
  tdFirstInGroup: {},
  cWeek: { width: 92 },
  cRange: { width: 148 },
  cSubject: { width: 104 },
  cContent: { flex: 1 },
  cNum: { width: 104 },
  cRate: { width: 84 },
  cRefl: { width: 240, borderRightWidth: 0 },
  thText: { fontSize: 14, fontWeight: '700', color: '#FFFFFF', textAlign: 'center' },
  centerText: { fontSize: 14, color: INK, textAlign: 'center' },
  contentText: { fontSize: 14, color: INK },
  suppText: { fontSize: 14, color: FAINT },
  otherSubjectText: { fontSize: 12, color: INK, textAlign: 'center' },
  // Phase 50: 振り返りは全文表示のままコンパクト化し、上端揃えにする
  // （長い振り返りで他のセルが中央寄せのまま下がって見えないように）
  reflCell: { justifyContent: 'flex-start' },
  reflText: { fontSize: 12, lineHeight: 15, color: INK },
  totalLabel: { flex: 1, alignItems: 'center' },
  totalLabelText: { fontSize: 15, fontWeight: '700', color: ORANGE_TEXT },
  totalNumText: { fontSize: 14.5, fontWeight: '700', color: ORANGE_TEXT, textAlign: 'center' },
});
