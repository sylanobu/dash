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
  RecordSheetDay,
  StatsResponse,
  fetchMonth,
  fetchRecordSheet,
} from '../lib/api';
import { useAuth } from '../lib/AuthContext';
import {
  addDays,
  fmtDateJa,
  mondayOf,
  todayJst,
} from '../lib/date';
import { captureAndShareSheet } from '../lib/sheetCapture';
import { C, FONT, common } from '../lib/theme';
import { Seg } from './fields';
import { RecordSheetView, SHEET_WIDTH, buildSheetRows } from './RecordSheet';
import { XIcon } from './ui';

type Mode = 'day' | 'week';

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
  const [anchor, setAnchor] = useState<string>(() => todayJst());
  const [sheetDays, setSheetDays] = useState<RecordSheetDay[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [monthTasks, setMonthTasks] = useState<DashTask[]>([]);
  const [monthKadai, setMonthKadai] = useState<DashTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState('');
  const sheetRef = useRef<React.ElementRef<typeof View>>(null);

  const from = mode === 'week' ? mondayOf(anchor) : anchor;
  const to = mode === 'week' ? addDays(from, 6) : anchor;
  const today = todayJst();
  const isCurrent = mode === 'week' ? from === mondayOf(today) : anchor === today;

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    try {
      const yms = [...new Set([from.slice(0, 7), to.slice(0, 7)])];
      const [sheet, ...months] = await Promise.all([
        fetchRecordSheet(from, to),
        ...yms.map((ym) => fetchMonth(ym)),
      ]);
      setSheetDays(sheet.days || []);
      setUnavailable(!!sheet.unavailable);
      setMonthTasks(months.flatMap((m) => m.tasks || []));
      setMonthKadai(months.flatMap((m) => m.kadai || []));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
        return;
      }
      setErr('記録を読み込めませんでした');
      setSheetDays(null);
    } finally {
      setLoading(false);
    }
  }, [from, to, signOut]);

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

  const step = (dir: number) => {
    setAnchor((a) => addDays(a, dir * (mode === 'week' ? 7 : 1)));
    setDoneMsg('');
  };

  const doExport = async () => {
    if (!rows || busy) return;
    setBusy(true);
    setErr('');
    setDoneMsg('');
    try {
      const filename =
        mode === 'week'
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

  const rangeLabel =
    mode === 'week'
      ? `${from.slice(0, 4)}年${fmtDateJa(from)}〜${fmtDateJa(to)}`
      : `${from.slice(0, 4)}年${fmtDateJa(from)}`;
  const stepLabel =
    mode === 'week'
      ? `${Number(from.slice(5, 7))}/${Number(from.slice(8, 10))}〜${Number(to.slice(5, 7))}/${Number(to.slice(8, 10))}`
      : fmtDateJa(anchor);

  return (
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
                onPress={() => setAnchor(todayJst())}
                hitSlop={8}
              >
                <Text style={styles.currentBtnText}>
                  {mode === 'week' ? '今週' : '今日'}に戻す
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

        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingVertical: 10 }}
        >
          {loading || !rows ? (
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
                <RecordSheetView
                  rangeLabel={rangeLabel}
                  weekly={mode === 'week'}
                  rows={rows}
                />
              </View>
            </ScrollView>
          )}
        </ScrollView>

        <View style={[styles.actionBar, { paddingBottom: insets.bottom + 12 }]}>
          {doneMsg ? <Text style={styles.doneText}>{doneMsg}</Text> : null}
          {err && rows ? <Text style={styles.errText}>{err}</Text> : null}
          <Pressable
            style={[
              common.primaryBtn,
              styles.exportBtn,
              (busy || !rows) && { opacity: 0.5 },
            ]}
            onPress={doExport}
            disabled={busy || !rows}
          >
            <Text style={common.primaryBtnText}>
              {busy ? '書き出し中…' : 'PNGで書き出す'}
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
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
