import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ApiError,
  DashTask,
  MonthlySheetResponse,
  MonthlySheetRow,
  RecordSheetDay,
  RecordSheetWeek,
  StatsResponse,
  fetchMonthlySheet,
  fetchMonth,
  fetchRecordSheet,
} from '../lib/api';
import { QueuedReason, queuedMessage, runMutation } from '../lib/offlineQueue';
import { errorReason } from '../lib/errors';
import { useAuth } from '../lib/AuthContext';
import {
  addDays,
  fmtDateJa,
  mondayOf,
  recordTodayJst,
} from '../lib/date';
import { useResyncHandler } from '../lib/resync';
import { captureAndShareSheet } from '../lib/sheetCapture';
import { C, FONT, common } from '../lib/theme';
import { Fld, Input, Popup, Seg, UnitInput } from './fields';
import { MonthlySheetView } from './MonthlySheet';
import { RecordSheetView, SHEET_WIDTH, buildSheetRows } from './RecordSheet';
import { Btn, XIcon } from './ui';

type Mode = 'day' | 'week' | 'month';

/** アプリ内編集の対象（Phase 24: 週の目標・目標時間・週の振り返り・日次メモ。
 * Phase 26: 自己評価○△× — 日次はメモのポップアップ内、週は専用ポップアップ。
 * Phase 27: 月間目標・計画行（内容/目標時間/振り返り）） */
type EditTarget =
  | { kind: 'goal' }
  | { kind: 'target' }
  | { kind: 'weekReflection' }
  | { kind: 'weekEval' }
  | { kind: 'memo'; date: string }
  | { kind: 'monthGoal' }
  | { kind: 'monthRow'; row: MonthlySheetRow };

/**
 * 学習記録表（学校提出様式）の画像書き出しフロー。
 * 対象（1日 / 週・月曜〜日曜）を選び、シートをプレビューして PNG で書き出す。
 * Web は DOM-to-image でダウンロード、ネイティブは view-shot + 共有シート
 * （sheetCapture のプラットフォーム別実装）。
 */
export default function RecordSheetExport({
  visible,
  onClose,
  stats,
}: {
  visible: boolean;
  onClose: () => void;
  stats: StatsResponse | null;
}) {
  const { signOut } = useAuth();
  const insets = useSafeAreaInsets();
  const { width: winW } = useWindowDimensions();
  const [mode, setMode] = useState<Mode>('week');
  const [anchor, setAnchor] = useState<string>(() => recordTodayJst());
  const [sheetDays, setSheetDays] = useState<RecordSheetDay[] | null>(null);
  const [sheetWeek, setSheetWeek] = useState<RecordSheetWeek | null>(null);
  const [monthly, setMonthly] = useState<MonthlySheetResponse | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [monthTasks, setMonthTasks] = useState<DashTask[]>([]);
  const [monthKadai, setMonthKadai] = useState<DashTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState('');
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [editText, setEditText] = useState('');
  /** 月間計画行の編集用（目標時間・振り返り、Phase 27） */
  const [editText2, setEditText2] = useState('');
  const [editText3, setEditText3] = useState('');
  /** 自己評価の編集中の値（'' = 未選択、Phase 26） */
  const [editEval, setEditEval] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState('');
  const sheetRef = useRef<React.ElementRef<typeof View>>(null);

  const from = mode === 'week' ? mondayOf(anchor) : anchor;
  const to = mode === 'week' ? addDays(from, 6) : anchor;
  /** 月モードの対象月（YYYY-MM） */
  const ym = anchor.slice(0, 7);
  /** 週フィールドの保存キー（表示中期間が属する週の月曜） */
  const monday = mondayOf(from);
  const today = recordTodayJst();
  const isCurrent =
    mode === 'week'
      ? from === mondayOf(today)
      : mode === 'month'
        ? ym === today.slice(0, 7)
        : anchor === today;

  const load = useCallback(async (): Promise<boolean> => {
    setLoading(true);
    setErr('');
    try {
      if (mode === 'month') {
        // Phase 27: 月間計画表（計画行＋実績は Worker が返す）
        const sheet = await fetchMonthlySheet(ym);
        setMonthly(sheet);
        setUnavailable(false);
        if (sheet.error && sheet.stale) {
          // 前回分を表示中。最新でない旨だけ伝える。
          setErr(`最新でない可能性があります（${sheet.error.slice(0, 100)}）`);
          return true;
        }
        if (sheet.error) {
          setErr(`月間計画表を読み込めませんでした（${sheet.error.slice(0, 100)}）`);
          return false;
        }
        return true;
      }
      const yms = [...new Set([from.slice(0, 7), to.slice(0, 7)])];
      const [sheet, ...months] = await Promise.all([
        fetchRecordSheet(from, to),
        ...yms.map((m) => fetchMonth(m)),
      ]);
      setSheetDays(sheet.days || []);
      setSheetWeek(sheet.week || null);
      setUnavailable(!!sheet.unavailable);
      setMonthTasks(months.flatMap((m) => m.tasks || []));
      setMonthKadai(months.flatMap((m) => m.kadai || []));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
        return false;
      }
      setErr(
        (mode === 'month'
          ? '月間計画表を読み込めませんでした'
          : '記録を読み込めませんでした') + errorReason(e)
      );
      if (mode === 'month') setMonthly(null);
      else setSheetDays(null);
      return false;
    } finally {
      setLoading(false);
    }
  }, [mode, ym, from, to, signOut]);

  // Phase 42: 統計の引っ張り再同期／すべて再同期に追随する。
  // 開いている間は表示中の表を取り直し、閉じている間は古い表を捨てて
  // 次に開いたときの通常取得に任せる。
  useResyncHandler(
    'stats',
    useCallback(async () => {
      if (visible) {
        if (!(await load())) {
          throw new Error('学習記録表の再同期に失敗しました');
        }
        return;
      }
      setSheetDays(null);
      setSheetWeek(null);
      setMonthly(null);
      setMonthTasks([]);
      setMonthKadai([]);
      setUnavailable(false);
      setErr('');
      setDoneMsg('');
    }, [visible, load])
  );

  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      load();
    }
  }, [visible, load]);

  const statsByDate = useMemo(
    () => new Map((stats?.days || []).map((d) => [d.date, d])),
    [stats]
  );
  const rows = useMemo(() => {
    if (!sheetDays) return null;
    return buildSheetRows(from, to, sheetDays, statsByDate, monthTasks, monthKadai);
  }, [from, to, sheetDays, statsByDate, monthTasks, monthKadai]);

  /** 表示できるシートがあるか（月モードは monthly、日/週モードは rows） */
  const sheetReady = mode === 'month' ? !!monthly : !!rows;

  const step = (dir: number) => {
    if (mode === 'month') {
      setAnchor((a) => {
        const [y, m] = a.slice(0, 7).split('-').map(Number);
        const d = new Date(y, m - 1 + dir, 1);
        const p = (x: number) => String(x).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-01`;
      });
    } else {
      setAnchor((a) => addDays(a, dir * (mode === 'week' ? 7 : 1)));
    }
    setDoneMsg('');
  };

  /* ---------- アプリ内編集（Phase 24） ---------- */
  const openEdit = (t: EditTarget) => {
    setSaveErr('');
    if (t.kind === 'goal') setEditText(sheetWeek?.goal || '');
    else if (t.kind === 'target')
      setEditText(sheetWeek?.targetHours != null ? String(sheetWeek.targetHours) : '');
    else if (t.kind === 'weekReflection') setEditText(sheetWeek?.reflection || '');
    else if (t.kind === 'weekEval') setEditEval(sheetWeek?.eval || '');
    else if (t.kind === 'monthGoal') setEditText(monthly?.goal || '');
    else if (t.kind === 'monthRow') {
      setEditText(t.row.content || '');
      setEditText2(t.row.targetHours != null ? String(t.row.targetHours) : '');
      setEditText3(t.row.reflection || '');
    }
    else {
      const day = (sheetDays || []).find((d) => d.date === t.date);
      setEditText(day?.memo || '');
      setEditEval(day?.eval || '');
    }
    setEditTarget(t);
  };

  const doSaveEdit = async () => {
    if (!editTarget || saving) return;
    setSaving(true);
    setSaveErr('');
    // Phase 44: オフライン時はキューへ入り、画面は楽観更新する
    let queued = false;
    let queuedReason: QueuedReason | undefined;
    try {
      if (editTarget.kind === 'monthGoal') {
        // Phase 27: 月間目標（月間記録DBへ保存）
        const r = await runMutation(
          'monthlyGoal',
          { ym, goal: editText },
          '月間目標の保存'
        );
        if (r.status === 'queued') {
          queued = true;
          queuedReason = r.queuedReason;
          setMonthly((m) => (m ? { ...m, goal: editText } : m));
        } else {
          const sheet = await fetchMonthlySheet(ym);
          setMonthly(sheet);
        }
      } else if (editTarget.kind === 'monthRow') {
        // Phase 27: 計画行（内容・目標時間・振り返り）
        const t = editText2.trim();
        let targetHours: number | null = null;
        if (t !== '') {
          const n = Number(t);
          if (!Number.isFinite(n) || n < 0) {
            setSaveErr('目標時間は0以上の数値で入力してください');
            setSaving(false);
            return;
          }
          targetHours = n;
        }
        const rowId = editTarget.row.id as string;
        const r = await runMutation<{
          sheet: MonthlySheetResponse | null;
        }>(
          'monthlyRow',
          {
            id: rowId,
            content: editText,
            targetHours,
            reflection: editText3,
          },
          '月間計画行の保存'
        );
        if (r.status === 'queued') {
          queued = true;
          queuedReason = r.queuedReason;
          setMonthly((m) =>
            m
              ? {
                  ...m,
                  rows: m.rows.map((row) =>
                    row.id === rowId
                      ? {
                          ...row,
                          content: editText,
                          targetHours,
                          reflection: editText3,
                        }
                      : row
                  ),
                }
              : m
          );
        } else if (r.value.sheet) setMonthly(r.value.sheet);
        else {
          const sheet = await fetchMonthlySheet(ym);
          setMonthly(sheet);
        }
      } else if (editTarget.kind === 'memo') {
        // Phase 26: メモと自己評価を一緒に保存する（'' の評価はクリア）
        const r = await runMutation(
          'sheetMemo',
          {
            date: editTarget.date,
            memo: editText,
            eval: editEval === '' ? null : editEval,
          },
          '日次振り返りの保存'
        );
        if (r.status === 'queued') { queued = true; queuedReason = r.queuedReason; }
        const date = editTarget.date;
        setSheetDays((ds) =>
          (ds || []).map((d) =>
            d.date === date ? { ...d, memo: editText, eval: editEval } : d
          )
        );
      } else if (editTarget.kind === 'weekEval') {
        // Phase 26: 週の自己評価（'' はクリア）
        const r = await runMutation<{ week: RecordSheetWeek }>(
          'sheetWeek',
          {
            monday,
            eval: editEval === '' ? null : editEval,
          },
          '週の自己評価の保存'
        );
        if (r.status === 'queued') {
          queued = true;
          queuedReason = r.queuedReason;
          setSheetWeek((w) => (w ? { ...w, eval: editEval } : w));
        } else {
          setSheetWeek(r.value.week);
        }
      } else {
        const body: {
          monday: string;
          goal?: string;
          reflection?: string;
          targetHours?: number | null;
        } = { monday };
        if (editTarget.kind === 'goal') body.goal = editText;
        else if (editTarget.kind === 'weekReflection') body.reflection = editText;
        else {
          const t = editText.trim();
          if (t === '') body.targetHours = null;
          else {
            const n = Number(t);
            if (!Number.isFinite(n) || n < 0) {
              setSaveErr('目標学習時間は0以上の数値で入力してください');
              setSaving(false);
              return;
            }
            body.targetHours = n;
          }
        }
        const r = await runMutation<{ week: RecordSheetWeek }>(
          'sheetWeek',
          body as unknown as Record<string, unknown>,
          '週間記録の保存'
        );
        if (r.status === 'queued') {
          queued = true;
          queuedReason = r.queuedReason;
          setSheetWeek((w) =>
            w
              ? {
                  ...w,
                  ...(body.goal !== undefined ? { goal: body.goal } : {}),
                  ...(body.reflection !== undefined
                    ? { reflection: body.reflection }
                    : {}),
                  ...(body.targetHours !== undefined
                    ? { targetHours: body.targetHours }
                    : {}),
                }
              : w
          );
        } else {
          setSheetWeek(r.value.week);
        }
      }
      setEditTarget(null);
      setDoneMsg(
        queued ? queuedMessage(queuedReason) : '保存しました'
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
        return;
      }
      setSaveErr('保存に失敗しました' + errorReason(e));
    } finally {
      setSaving(false);
    }
  };

  const doExport = async () => {
    if (!sheetReady || busy) return;
    setBusy(true);
    setErr('');
    setDoneMsg('');
    try {
      const filename =
        mode === 'month'
          ? `学習計画表_${ym}.png`
          : mode === 'week'
            ? `学習記録表_${from}_${to}.png`
            : `学習記録表_${anchor}.png`;
      await captureAndShareSheet(sheetRef, filename);
      setDoneMsg('PNGを書き出しました');
    } catch (e) {
      setErr(e instanceof Error ? e.message : '書き出しに失敗しました');
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  const stepLabel =
    mode === 'month'
      ? `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`
      : mode === 'week'
        ? `${Number(from.slice(5, 7))}/${Number(from.slice(8, 10))}〜${Number(to.slice(5, 7))}/${Number(to.slice(8, 10))}`
        : fmtDateJa(anchor);

  const editTitle =
    editTarget?.kind === 'goal'
      ? '週の目標を編集'
      : editTarget?.kind === 'target'
        ? '目標学習時間を編集'
        : editTarget?.kind === 'weekReflection'
          ? '週の振り返りを編集'
          : editTarget?.kind === 'weekEval'
            ? '週の評価を編集'
            : editTarget?.kind === 'monthGoal'
              ? '月間目標を編集'
              : editTarget?.kind === 'monthRow'
                ? '計画を編集'
                : '振り返りメモを編集';
  const editFldLabel =
    editTarget?.kind === 'goal'
      ? '週の目標'
      : editTarget?.kind === 'weekReflection'
        ? '週の振り返り'
        : editTarget?.kind === 'monthGoal'
          ? '月間目標'
          : editTarget?.kind === 'memo'
            ? `${fmtDateJa(editTarget.date)}の振り返りメモ`
            : '';

  return (
    <>
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <View style={[common.screen, { paddingTop: insets.top }]}>
        <View style={styles.head}>
          <Pressable
            onPress={onClose}
            hitSlop={10}
            accessibilityLabel="閉じる"
            style={styles.closeBtn}
          >
            <XIcon size={17} strokeWidth={2.4} color={C.ink} />
          </Pressable>
          <Text style={styles.title}>学習記録の書き出し</Text>
          <View style={{ width: 34 }} />
        </View>

        <View style={styles.controls}>
          <Seg
            value={mode}
            variant="stats"
            options={[
              ['day', '日'],
              ['week', '週'],
              ['month', '月'],
            ]}
            onChange={(v) => {
              setMode(v);
              setDoneMsg('');
            }}
          />
          <View style={styles.stepper}>
            <Pressable
              style={styles.navBtn}
              onPress={() => step(-1)}
              hitSlop={8}
              accessibilityLabel="前の期間"
            >
              <Text style={styles.navBtnText}>‹</Text>
            </Pressable>
            <Text style={styles.stepLabel}>{stepLabel}</Text>
            <Pressable
              style={styles.navBtn}
              onPress={() => step(1)}
              hitSlop={8}
              accessibilityLabel="次の期間"
            >
              <Text style={styles.navBtnText}>›</Text>
            </Pressable>
            {!isCurrent && (
              <Pressable
                style={styles.currentBtn}
                onPress={() => setAnchor(recordTodayJst())}
                hitSlop={8}
              >
                <Text style={styles.currentBtnText}>
                  {mode === 'week' ? '今週' : mode === 'month' ? '今月' : '今日'}に戻す
                </Text>
              </Pressable>
            )}
          </View>
        </View>
        {unavailable && (
          <Text style={styles.note}>
            学習記録DBの欄（起床・就寝など）は読み込めなかったため空欄です
          </Text>
        )}

        {/* アプリ内編集（Phase 24）: 週の目標・目標時間・週の振り返り */}
        {mode !== 'month' && rows && (
          <View style={styles.editBar}>
            <Pressable
              testID="sheet-edit-goal"
              style={styles.editBtn}
              onPress={() => openEdit({ kind: 'goal' })}
              hitSlop={6}
            >
              <Text style={styles.editBtnText}>週の目標を編集</Text>
            </Pressable>
            <Pressable
              testID="sheet-edit-target"
              style={styles.editBtn}
              onPress={() => openEdit({ kind: 'target' })}
              hitSlop={6}
            >
              <Text style={styles.editBtnText}>目標時間を編集</Text>
            </Pressable>
            <Pressable
              testID="sheet-edit-week-reflection"
              style={styles.editBtn}
              onPress={() => openEdit({ kind: 'weekReflection' })}
              hitSlop={6}
            >
              <Text style={styles.editBtnText}>週の振り返りを編集</Text>
            </Pressable>
            <Pressable
              testID="sheet-edit-week-eval"
              style={styles.editBtn}
              onPress={() => openEdit({ kind: 'weekEval' })}
              hitSlop={6}
            >
              <Text style={styles.editBtnText}>週の評価を編集</Text>
            </Pressable>
          </View>
        )}

        {/* アプリ内編集（Phase 27）: 月間目標 */}
        {mode === 'month' && monthly && (
          <View style={styles.editBar}>
            <Pressable
              testID="monthly-edit-goal"
              style={styles.editBtn}
              onPress={() => openEdit({ kind: 'monthGoal' })}
              hitSlop={6}
            >
              <Text style={styles.editBtnText}>月間目標を編集</Text>
            </Pressable>
          </View>
        )}

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingVertical: 10 }}
        >
          {loading || !sheetReady ? (
            <View style={styles.center}>
              {err ? (
                <>
                  <Text style={styles.errText}>{err}</Text>
                  <Pressable
                    style={[common.primaryBtn, { paddingHorizontal: 28 }]}
                    onPress={load}
                  >
                    <Text style={common.primaryBtnText}>再読み込み</Text>
                  </Pressable>
                </>
              ) : (
                <ActivityIndicator color={C.blue} size="large" />
              )}
            </View>
          ) : (
            <>
              <ScrollView
                horizontal
                contentContainerStyle={[
                  styles.hContent,
                  winW > SHEET_WIDTH + 28 && styles.hCenter,
                ]}
                showsHorizontalScrollIndicator={false}
              >
                <View
                  ref={sheetRef}
                  nativeID="record-sheet"
                  collapsable={false}
                  style={styles.captureWrap}
                >
                  {mode === 'month' && monthly ? (
                    <MonthlySheetView
                      ym={monthly.ym}
                      goal={monthly.goal}
                      rows={monthly.rows}
                      totals={monthly.totals}
                      otherWeeks={monthly.otherWeeks}
                    />
                  ) : (
                    <RecordSheetView
                      weekly={mode === 'week'}
                      rows={rows || []}
                      week={sheetWeek}
                    />
                  )}
                </View>
              </ScrollView>
              {mode === 'month' && monthly ? (
                <>
                  {/* アプリ内編集（Phase 27）: 計画行ごとの編集（内容・目標時間・振り返り） */}
                  <View style={styles.memoList}>
                    <Text style={styles.memoListTitle}>
                      計画の編集（内容・目標時間・振り返り）
                    </Text>
                    {monthly.rows
                      .filter((r) => !r.supplementary)
                      .map((r) => (
                        <View key={r.id} style={styles.memoRow}>
                          <Text style={styles.memoDate}>
                            {r.week} {r.subject}
                          </Text>
                          <Text
                            style={[
                              styles.memoPreview,
                              !r.content && styles.memoEmpty,
                            ]}
                            numberOfLines={1}
                          >
                            {r.content || '未記入'}
                          </Text>
                          <Pressable
                            testID={`monthly-edit-row-${r.id}`}
                            style={styles.memoEditBtn}
                            onPress={() => openEdit({ kind: 'monthRow', row: r })}
                            hitSlop={6}
                          >
                            <Text style={styles.editBtnText}>編集</Text>
                          </Pressable>
                        </View>
                      ))}
                  </View>
                </>
              ) : (
              <>
              {/* アプリ内編集（Phase 24）: 日ごとの振り返りメモ＋自己評価（Phase 26） */}
              <View style={styles.memoList}>
                <Text style={styles.memoListTitle}>振り返りメモ・自己評価の編集</Text>
                {(rows || []).map((r) => (
                  <View key={r.date} style={styles.memoRow}>
                    <Text style={styles.memoDate}>
                      {r.mdLabel}（{r.dow}）
                    </Text>
                    <Text
                      style={[styles.memoPreview, !r.memo && styles.memoEmpty]}
                      numberOfLines={1}
                    >
                      {r.memo || '未記入'}
                    </Text>
                    <Pressable
                      testID={`sheet-edit-memo-${r.date}`}
                      style={styles.memoEditBtn}
                      onPress={() => openEdit({ kind: 'memo', date: r.date })}
                      hitSlop={6}
                    >
                      <Text style={styles.editBtnText}>編集</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
              </>
              )}
            </>
          )}
        </ScrollView>

        <View style={[styles.actionBar, { paddingBottom: insets.bottom + 12 }]}>
          {doneMsg ? <Text style={styles.doneText}>{doneMsg}</Text> : null}
          {err && sheetReady ? <Text style={styles.errText}>{err}</Text> : null}
          <Pressable
            style={[
              common.primaryBtn,
              styles.exportBtn,
              (busy || !sheetReady) && { opacity: 0.5 },
            ]}
            onPress={doExport}
            disabled={busy || !sheetReady}
          >
            <Text style={common.primaryBtnText}>
              {busy ? '書き出し中…' : 'PNGで書き出す'}
            </Text>
          </Pressable>
        </View>
      {/* 編集ポップアップ（アプリ共通のガラス様式）。
          Phase 31: 必ず書き出しモーダルの内側（子孫）に置くこと。iOS では
          表示中モーダルの外（兄弟）に置いた Modal は提示されず、タップが
          反応しても何も開かない（Web ではポータルで積み重なるため無症状）。
          時間割の予定エディタ等、開くものは全てモーダル内側に置いてある。 */}
      <Popup
        visible={!!editTarget}
        title={editTitle}
        onClose={() => setEditTarget(null)}
        closeVariant="icon"
      >
        {editTarget?.kind === 'target' ? (
          <Fld label="目標学習時間">
            <UnitInput
              unit="時間"
              value={editText}
              onChangeText={setEditText}
              keyboardType="decimal-pad"
              placeholder="例: 15"
            />
          </Fld>
        ) : editTarget?.kind === 'monthRow' ? (
          <>
            <Fld label="学習内容・目標">
              <Input
                value={editText}
                onChangeText={setEditText}
                placeholder="未記入"
                multiline
                style={{ minHeight: 56, textAlignVertical: 'top' }}
              />
            </Fld>
            <Fld label="目標時間">
              <UnitInput
                unit="時間"
                value={editText2}
                onChangeText={setEditText2}
                keyboardType="decimal-pad"
                placeholder="例: 10.5"
              />
            </Fld>
            <Fld label="振り返り">
              <Input
                value={editText3}
                onChangeText={setEditText3}
                placeholder="未記入"
                multiline
                style={{ minHeight: 56, textAlignVertical: 'top' }}
              />
            </Fld>
          </>
        ) : editTarget?.kind === 'weekEval' ? (
          <Fld label="週の自己評価">
            <Seg
              value={editEval}
              options={[
                ['', '未選択'],
                ['○', '○'],
                ['△', '△'],
                ['×', '×'],
              ]}
              onChange={setEditEval}
            />
          </Fld>
        ) : (
          <>
            <Fld label={editFldLabel}>
              <Input
                value={editText}
                onChangeText={setEditText}
                placeholder="未記入"
                multiline
                style={{ minHeight: 64, textAlignVertical: 'top' }}
              />
            </Fld>
            {editTarget?.kind === 'memo' && (
              <Fld label="自己評価">
                <Seg
                  value={editEval}
                  options={[
                    ['', '未選択'],
                    ['○', '○'],
                    ['△', '△'],
                    ['×', '×'],
                  ]}
                  onChange={setEditEval}
                />
              </Fld>
            )}
          </>
        )}
        {saveErr ? <Text style={styles.errText}>{saveErr}</Text> : null}
        <Btn
          label="保存する"
          variant="blue"
          disabled={saving}
          onPress={doSaveEdit}
          style={{ marginTop: 16 }}
        />
      </Popup>
      </View>
    </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 8,
    marginBottom: 10,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontFamily: FONT, fontSize: 16.5, fontWeight: '700', color: C.ink },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    marginBottom: 6,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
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
  navBtnText: { fontFamily: FONT, fontSize: 15, color: C.ink, lineHeight: 17 },
  stepLabel: {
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
  note: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    paddingHorizontal: 14,
    marginBottom: 4,
  },
  /* アプリ内編集（Phase 24） */
  editBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 14,
    marginBottom: 2,
  },
  editBtn: {
    height: 30,
    paddingHorizontal: 13,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  editBtnText: { fontFamily: FONT, fontSize: 12, color: C.ink },
  memoList: { paddingHorizontal: 14, marginTop: 14, gap: 8 },
  memoListTitle: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: C.slate,
    marginBottom: 2,
  },
  memoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.45)',
  },
  memoDate: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  memoPreview: { fontFamily: FONT, flex: 1, fontSize: 12.5, color: C.ink },
  memoEmpty: { color: C.faint },
  memoEditBtn: {
    height: 28,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.glassBorder,
    backgroundColor: 'rgba(255,255,255,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { alignItems: 'center', justifyContent: 'center', gap: 14, paddingVertical: 60 },
  hContent: { paddingHorizontal: 14 },
  hCenter: { flexGrow: 1, justifyContent: 'center' },
  captureWrap: {
    backgroundColor: '#FFFFFF',
    borderRadius: 4,
    shadowColor: '#141820',
    shadowOpacity: 0.12,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
    alignSelf: 'flex-start',
  },
  actionBar: {
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 8,
    alignItems: 'stretch',
  },
  exportBtn: { alignItems: 'center', justifyContent: 'center' },
  doneText: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
    textAlign: 'center',
  },
  errText: { fontFamily: FONT, color: C.red, fontSize: 13, textAlign: 'center' },
});
