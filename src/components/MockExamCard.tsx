import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  ApiError,
  FetchFailure,
  MockExamItem,
  addMockExam,
  createReviewTask,
  deleteMockExam,
  updateMockExam,
} from '../lib/api';
import {
  fetchMockExamsWithCache,
  loadMockExamsCache,
  saveMockExamsCache,
  useAutoRefetchWhenCached,
} from '../lib/dataCache';
import { cacheNoticeText } from '../lib/dataCachePlan';
import { useAuth } from '../lib/AuthContext';
import { fmtDateJa, todayJst } from '../lib/date';
import {
  FieldAggregate,
  MOCK_EXAM_KINDS,
  MockExamInput,
  MockInputErrors,
  TOTAL_QUESTION,
  buildMatrix,
  countUnmapped,
  examKey,
  groupByExam,
  lossRate,
  lossTint,
  officialCategoriesFor,
  topWeak,
  topWeakFields,
  validateMockInput,
} from '../lib/mockExam';
import { useResyncHandler } from '../lib/resync';
import { createFetchGate } from '../lib/fetchGate';
import { RECORD_SUBJECTS } from '../lib/subjects';
import { C, FONT, glassBlur, glassShadow } from '../lib/theme';
import { DelButton, DelConfirm } from './EditPopups';
import { DateField, Fld, Input, Popup, UnitInput } from './fields';
import { GlassFill } from './GlassFill';
import { SubjectChips } from './SubjectChips';
import { Btn, Flash, PlusIcon, useFlash } from './ui';

const QUESTION_PRESETS = [
  TOTAL_QUESTION,
  '大問1',
  '大問2',
  '大問3',
  '大問4',
  '大問5',
  '大問6',
];

function fmtScore(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

function pct(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

function mdLabel(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
}

type ReviewState = 'creating' | 'done';

/**
 * 模試カルテ（統計タブ用カード）。
 * - 読み込みはキャッシュ即時表示＋背景更新（統計画面と同じ読み取り層）
 * - 保存・削除はローカル状態を即時反映し、通信は後追い（失敗時はロールバック）
 * - 要注意TOP3（最新模試の失点率上位）から解き直しタスクを作成できる
 */
export default function MockExamCard({
  onToast,
}: {
  /** 統計画面のトーストへ出す場合に渡す。未指定ならカード内で表示する */
  onToast?: (text: string) => void;
}) {
  const { signOut } = useAuth();
  const [localToast, localFlash] = useFlash();
  const toast = onToast ?? localFlash;

  const [items, setItems] = useState<MockExamItem[] | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [failure, setFailure] = useState<FetchFailure | null>(null);
  const [loadError, setLoadError] = useState(false);
  const itemsRef = useRef<MockExamItem[] | null>(null);
  const lastLoadAtRef = useRef(0);
  // 取得世代とローカル操作の世代。取得中に追加・編集・削除が
  // あったら、その取得結果で楽観表示を上書きしない
  const fetchGateRef = useRef(createFetchGate());
  const mutationSeqRef = useRef(0);
  const loadRef = useRef<(() => Promise<boolean>) | null>(null);
  const [reviewState, setReviewState] = useState<Record<string, ReviewState>>(
    {}
  );
  // 共通表示（分野軸）の科目フィルタ。"" = 全科目
  const [filterSubject, setFilterSubject] = useState('');

  // 入力フォーム（閉じても保持し、開くたびに初期値を入れ直す）
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exam, setExam] = useState('');
  const [kind, setKind] = useState<string>('東進模試');
  const [date, setDate] = useState(todayJst());
  const [subject, setSubject] = useState('英語');
  const [question, setQuestion] = useState(TOTAL_QUESTION);
  const [field, setField] = useState('');
  const [maxText, setMaxText] = useState('');
  const [scoreText, setScoreText] = useState('');
  const [formErrors, setFormErrors] = useState<MockInputErrors>({});

  const applyItems = useCallback((next: MockExamItem[]) => {
    // 応答が想定と違う形でも画面を落とさない（items が無い応答は空として扱う）
    const safe = Array.isArray(next) ? next : [];
    itemsRef.current = safe;
    setItems(safe);
  }, []);

  const load = useCallback(async (): Promise<boolean> => {
    const generation = fetchGateRef.current.begin();
    const mutationAtStart = mutationSeqRef.current;
    lastLoadAtRef.current = Date.now();
    // 表示が無いときはまずキャッシュを出してから取り直す（統計画面と同じ）
    if (!itemsRef.current) {
      const c = await loadMockExamsCache();
      if (c) applyItems(c.payload.items);
    }
    try {
      const r = await fetchMockExamsWithCache();
      if (!fetchGateRef.current.isCurrent(generation)) return false;
      if (mutationSeqRef.current !== mutationAtStart) {
        // 取得中にローカル操作があった。楽観表示を守り、少し置いて取り直す
        setTimeout(() => void loadRef.current?.(), 1200);
        return false;
      }
      if (r.fromCache) {
        if (!itemsRef.current) applyItems(r.data.items);
        setCachedAt(r.cachedAt);
        setFailure(r.failure);
        setLoadError(false);
        return false;
      }
      applyItems(r.data.items);
      setCachedAt(null);
      setFailure(null);
      setLoadError(false);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await signOut();
        return false;
      }
      if (!itemsRef.current) setLoadError(true);
      return false;
    }
  }, [signOut, applyItems]);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useAutoRefetchWhenCached(cachedAt != null, load);

  useFocusEffect(
    useCallback(() => {
      if (cachedAt != null || Date.now() - lastLoadAtRef.current > 60000) {
        void load();
      }
    }, [cachedAt, load])
  );

  // 統計タブの引っ張り再同期に合わせて模試カルテも取り直す
  // （模試側の取得失敗で統計全体の再同期を失敗扱いにはしない）
  useResyncHandler(
    'stats',
    useCallback(async () => {
      await load();
    }, [load])
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const groups = useMemo(() => groupByExam(items ?? []), [items]);
  const latest = groups[0] ?? null;
  const weak = useMemo(
    () => (latest ? topWeak(latest.items, 3) : []),
    [latest]
  );

  // 共通表示（分野軸）: 科目フィルタ・マトリクス・最新模試の分野別ランキング
  const subjectsPresent = useMemo(() => {
    const present = new Set((items ?? []).map((i) => i.subject));
    const ordered = RECORD_SUBJECTS.filter((s) => present.has(s));
    const rest = [...present].filter((s) => !RECORD_SUBJECTS.includes(s));
    return [...ordered, ...rest];
  }, [items]);
  const matrix = useMemo(
    () => buildMatrix(items ?? [], filterSubject || undefined),
    [items, filterSubject]
  );
  const unmappedCount = useMemo(() => {
    const scoped = filterSubject
      ? (items ?? []).filter((i) => i.subject === filterSubject)
      : (items ?? []);
    return countUnmapped(scoped);
  }, [items, filterSubject]);
  const fieldRanking = useMemo<FieldAggregate[]>(() => {
    if (!latest) return [];
    const scoped = filterSubject
      ? (items ?? []).filter((i) => i.subject === filterSubject)
      : (items ?? []);
    return topWeakFields(scoped, examKey(latest.exam, latest.date), 999);
  }, [items, latest, filterSubject]);

  const fillForm = useCallback((input: MockExamInput) => {
    setExam(input.exam);
    setKind(input.kind ?? 'その他');
    setDate(input.date);
    setSubject(input.subject);
    setQuestion(input.question);
    setField(input.field ?? '');
    setMaxText(fmtScore(input.max));
    setScoreText(fmtScore(input.score));
    setFormErrors({});
    setConfirmDelete(false);
  }, []);

  const openAdd = useCallback(
    (prefill?: MockExamInput) => {
      setEditingId(null);
      if (prefill) {
        fillForm(prefill);
      } else {
        const prev = itemsRef.current?.[0];
        fillForm({
          exam: latest?.exam ?? prev?.exam ?? '',
          kind: latest?.kind || prev?.kind || '東進模試',
          date: todayJst(),
          subject: prev?.subject ?? '英語',
          question: TOTAL_QUESTION,
          field: '',
          max: 0,
          score: 0,
        });
        setMaxText('');
        setScoreText('');
      }
      setFormOpen(true);
    },
    [fillForm, latest]
  );

  const openEdit = useCallback(
    (item: MockExamItem) => {
      setEditingId(item.id);
      fillForm(item);
      setFormOpen(true);
    },
    [fillForm]
  );

  const saveCache = useCallback((next: MockExamItem[]) => {
    void saveMockExamsCache({ ok: true, items: next });
  }, []);

  const save = useCallback(() => {
    const max = maxText.trim() === '' ? NaN : Number(maxText);
    const score = scoreText.trim() === '' ? NaN : Number(scoreText);
    const input: MockExamInput = {
      exam: exam.trim(),
      kind,
      date,
      subject,
      question: question.trim(),
      field: field.trim(),
      max,
      score,
    };
    const validation = validateMockInput(input);
    if (!validation.ok) {
      setFormErrors(validation.errors);
      return;
    }
    // 即時描画: 先に閉じてローカルへ反映し、通信は後追い
    mutationSeqRef.current++;
    setFormOpen(false);
    const current = itemsRef.current ?? [];

    if (editingId) {
      const prev = current.find((i) => i.id === editingId);
      const optimistic: MockExamItem = {
        ...input,
        kind: input.kind ?? 'その他',
        field: input.field ?? '',
        id: editingId,
        lossRate: lossRate(input.max, input.score),
      };
      applyItems(current.map((i) => (i.id === editingId ? optimistic : i)));
      void (async () => {
        try {
          const res = await updateMockExam({ ...input, id: editingId });
          const next = (itemsRef.current ?? []).map((i) =>
            i.id === editingId && res.item ? res.item : i
          );
          applyItems(next);
          saveCache(next);
          toast('模試結果を保存しました');
        } catch {
          if (prev) {
            applyItems(
              (itemsRef.current ?? []).map((i) =>
                i.id === editingId ? prev : i
              )
            );
          }
          toast('保存に失敗しました');
          setEditingId(editingId);
          fillForm(input);
          setFormOpen(true);
        }
      })();
      return;
    }

    const tempId = `tmp-${Date.now()}-${Math.floor(Math.random() * 1000000)}`;
    const optimistic: MockExamItem = {
      ...input,
      kind: input.kind ?? 'その他',
      field: input.field ?? '',
      id: tempId,
      lossRate: lossRate(input.max, input.score),
    };
    applyItems([optimistic, ...current]);
    void (async () => {
      try {
        const res = await addMockExam(input);
        const cur = itemsRef.current ?? [];
        const next =
          res.item && !cur.some((i) => i.id === tempId || i.id === res.item.id)
            ? [res.item, ...cur]
            : cur.map((i) => (i.id === tempId && res.item ? res.item : i));
        applyItems(next);
        saveCache(next);
        toast('模試結果を追加しました');
      } catch {
        applyItems((itemsRef.current ?? []).filter((i) => i.id !== tempId));
        toast('追加に失敗しました');
        openAdd(input);
      }
    })();
  }, [
    exam,
    kind,
    date,
    subject,
    question,
    field,
    maxText,
    scoreText,
    editingId,
    applyItems,
    saveCache,
    toast,
    fillForm,
    openAdd,
  ]);

  const deleteEditing = useCallback(() => {
    if (!editingId) return;
    const current = itemsRef.current ?? [];
    const index = current.findIndex((i) => i.id === editingId);
    const prev = index >= 0 ? current[index] : null;
    mutationSeqRef.current++;
    setFormOpen(false);
    setConfirmDelete(false);
    applyItems(current.filter((i) => i.id !== editingId));
    if (editingId.startsWith('tmp-')) {
      // 追加送信中の一時行はローカル削除だけで確定させる
      saveCache(itemsRef.current ?? []);
      toast('模試結果を削除しました');
      return;
    }
    void (async () => {
      try {
        await deleteMockExam(editingId);
        saveCache(itemsRef.current ?? []);
        toast('模試結果を削除しました');
      } catch {
        if (prev) {
          const rest = itemsRef.current ?? [];
          const next = [...rest];
          next.splice(Math.min(index, next.length), 0, prev);
          applyItems(next);
        }
        toast('削除に失敗しました');
      }
    })();
  }, [editingId, applyItems, saveCache, toast]);

  const makeReviewTask = useCallback(
    (item: MockExamItem) => {
      if (reviewState[item.id]) return;
      // 押した瞬間にボタン状態を変える
      setReviewState((s) => ({ ...s, [item.id]: 'creating' }));
      void (async () => {
        try {
          await createReviewTask({
            subject: item.subject,
            question: item.question,
            exam: item.exam,
            date: item.date,
          });
          setReviewState((s) => ({ ...s, [item.id]: 'done' }));
          toast('解き直しタスクを作成しました');
        } catch {
          setReviewState((s) => {
            const next = { ...s };
            delete next[item.id];
            return next;
          });
          toast('解き直しタスクの作成に失敗しました');
        }
      })();
    },
    [reviewState, toast]
  );

  // 分野軸の解き直し: 共通分野名を question に渡す（Worker が
  // 「解き直し {科目}{共通分野}」を生成する）。未分類は科目合計の解き直し
  const makeFieldReviewTask = useCallback(
    (agg: FieldAggregate) => {
      if (!latest) return;
      const key = `field:${examKey(latest.exam, latest.date)}:${agg.subject}:${agg.field}`;
      if (reviewState[key]) return;
      setReviewState((s) => ({ ...s, [key]: 'creating' }));
      void (async () => {
        try {
          await createReviewTask({
            subject: agg.subject,
            question: agg.field ? agg.field : TOTAL_QUESTION,
            exam: latest.exam,
            date: latest.date,
          });
          setReviewState((s) => ({ ...s, [key]: 'done' }));
          toast('解き直しタスクを作成しました');
        } catch {
          setReviewState((s) => {
            const next = { ...s };
            delete next[key];
            return next;
          });
          toast('解き直しタスクの作成に失敗しました');
        }
      })();
    },
    [latest, reviewState, toast]
  );

  return (
    <View style={styles.widget}>
      <GlassFill radius={26} />
      <View style={styles.head}>
        <Text style={styles.h3}>模試カルテ</Text>
        <Pressable
          style={styles.addBtn}
          onPress={() => openAdd()}
          hitSlop={8}
          accessibilityLabel="模試結果を追加"
        >
          <PlusIcon color={C.blue} size={14} />
          <Text style={styles.addBtnText}>追加</Text>
        </Pressable>
      </View>

      {cachedAt != null && (
        <Text style={styles.cacheNotice}>
          {cacheNoticeText(cachedAt, todayJst(), failure)}
        </Text>
      )}

      {items === null ? (
        loadError ? (
          <View style={styles.centerBox}>
            <Text style={styles.empty}>模試結果を読み込めませんでした</Text>
            <Btn label="再読み込み" variant="blue" small onPress={() => void load()} />
          </View>
        ) : (
          <View style={styles.centerBox}>
            <ActivityIndicator color={C.blue} />
            <Text style={styles.loadingText}>読み込んでいます</Text>
          </View>
        )
      ) : items.length === 0 ? (
        <View style={styles.centerBox}>
          <Text style={styles.empty}>模試結果はまだありません</Text>
          <Btn label="模試結果を追加" variant="blue" onPress={() => openAdd()} />
        </View>
      ) : (
        <>
          {/* 共通表示（分野軸）: 複数の模試を科目×分野で横並びに比べる */}
          <Text style={styles.sectionTitle}>分野別の推移</Text>
          <View style={styles.chipRow}>
            {['', ...subjectsPresent].map((s) => {
              const on = filterSubject === s;
              return (
                <Pressable
                  key={s || 'all'}
                  style={[styles.chip, on && styles.chipOn]}
                  onPress={() => setFilterSubject(s)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {s || '全科目'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {matrix.rows.length === 0 ? (
            <Text style={styles.empty}>この科目の模試結果はまだありません</Text>
          ) : (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.matrixScroll}
            >
              <View>
                <View style={styles.matrixRow}>
                  <View style={styles.matrixLabelCell}>
                    <Text style={styles.matrixHeadText}>科目・分野</Text>
                  </View>
                  {matrix.columns.map((col) => (
                    <View key={col.key} style={styles.matrixCell}>
                      <Text style={styles.matrixHeadDate}>
                        {mdLabel(col.date)}
                      </Text>
                      <Text style={styles.matrixHeadExam} numberOfLines={2}>
                        {col.exam}
                      </Text>
                    </View>
                  ))}
                </View>
                {matrix.rows.map((row) => (
                  <View
                    key={`${row.subject}-${row.field}`}
                    style={styles.matrixRow}
                  >
                    <View style={styles.matrixLabelCell}>
                      <Text style={styles.matrixLabelText} numberOfLines={1}>
                        {filterSubject
                          ? row.label
                          : `${row.subject} ${row.label}`}
                      </Text>
                    </View>
                    {row.cells.map((cell, ci) => (
                      <View
                        key={matrix.columns[ci].key}
                        style={[
                          styles.matrixCell,
                          styles.matrixDataCell,
                          cell
                            ? { backgroundColor: lossTint(cell.lossRate) }
                            : styles.matrixEmptyCell,
                        ]}
                      >
                        {cell ? (
                          <Text style={styles.matrixPct}>
                            {pct(cell.lossRate)}
                          </Text>
                        ) : (
                          <Text style={styles.matrixDash}>—</Text>
                        )}
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          )}
          <Text style={styles.matrixNote}>
            数字は失点率（濃いほど失点が多い）。左から右へ推移が読めます
          </Text>
          {unmappedCount > 0 && (
            <Text style={styles.matrixNote}>
              対応付けのない記録 {unmappedCount}件（詳細表示のみ）
            </Text>
          )}

          {latest && fieldRanking.length > 0 && (
            <View style={styles.weakBox}>
              <Text style={styles.weakTitle}>
                最新模試の分野別ランキング（弱い順）
              </Text>
              {fieldRanking.map((agg, i) => {
                const key = `field:${examKey(latest.exam, latest.date)}:${agg.subject}:${agg.field}`;
                const state = reviewState[key];
                const isTop3 = i < 3;
                return (
                  <View
                    key={`${agg.subject}-${agg.field}`}
                    style={styles.weakRow}
                  >
                    <Text
                      style={[
                        styles.weakRank,
                        !isTop3 && styles.weakRankSub,
                      ]}
                    >
                      {i + 1}
                    </Text>
                    <View style={styles.weakMain}>
                      <Text style={styles.weakName} numberOfLines={1}>
                        {agg.subject} {agg.label}
                      </Text>
                      <Text style={styles.weakSub}>
                        {fmtScore(agg.totalScore)}/{fmtScore(agg.totalMax)}
                        点・失点率{' '}
                        <Text
                          style={isTop3 ? styles.weakPct : undefined}
                        >
                          {pct(agg.lossRate)}
                        </Text>
                      </Text>
                    </View>
                    {isTop3 ? (
                      <Pressable
                        style={[
                          styles.reviewBtn,
                          state === 'done' && styles.reviewBtnDone,
                        ]}
                        disabled={!!state}
                        onPress={() => makeFieldReviewTask(agg)}
                        hitSlop={6}
                        accessibilityLabel={`${agg.subject} ${agg.label} の解き直しタスクを作成`}
                      >
                        <Text
                          style={[
                            styles.reviewBtnText,
                            state === 'done' && styles.reviewBtnTextDone,
                          ]}
                        >
                          {state === 'creating'
                            ? '作成中…'
                            : state === 'done'
                              ? '作成済み'
                              : '解き直し'}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}

          <Text style={styles.sectionTitle}>模試ごとの詳細</Text>

          {groups.map((group) => (
            <View key={`${group.date}-${group.exam}`} style={styles.group}>
              <View style={styles.groupHead}>
                <View style={styles.groupHeadMain}>
                  <Text style={styles.examName} numberOfLines={1}>
                    {group.exam}
                  </Text>
                  <Text style={styles.examDate}>
                    {fmtDateJa(group.date)}
                    {group.kind ? `・${group.kind}` : ''}
                  </Text>
                </View>
                <Text style={styles.groupTotal}>
                  {fmtScore(group.totalScore)}/{fmtScore(group.totalMax)}点・
                  {pct(group.scoreRate)}
                </Text>
              </View>
              {latest &&
              examKey(group.exam, group.date) ===
                examKey(latest.exam, latest.date) &&
              weak.length > 0 ? (
                <View style={[styles.weakBox, styles.weakBoxInGroup]}>
                  <Text style={styles.weakTitle}>大問の要注意TOP3</Text>
                  {weak.map((item, i) => {
                    const state = reviewState[item.id];
                    return (
                      <View key={item.id} style={styles.weakRow}>
                        <Text style={styles.weakRank}>{i + 1}</Text>
                        <View style={styles.weakMain}>
                          <Text style={styles.weakName} numberOfLines={1}>
                            {item.question === TOTAL_QUESTION
                              ? item.subject
                              : `${item.subject} ${item.question}`}
                          </Text>
                          <Text style={styles.weakSub}>
                            {fmtScore(item.score)}/{fmtScore(item.max)}
                            点・失点率{' '}
                            <Text style={styles.weakPct}>
                              {pct(lossRate(item.max, item.score))}
                            </Text>
                          </Text>
                        </View>
                        <Pressable
                          style={[
                            styles.reviewBtn,
                            state === 'done' && styles.reviewBtnDone,
                          ]}
                          disabled={!!state}
                          onPress={() => makeReviewTask(item)}
                          hitSlop={6}
                          accessibilityLabel={`${item.subject} ${item.question} の解き直しタスクを作成`}
                        >
                          <Text
                            style={[
                              styles.reviewBtnText,
                              state === 'done' && styles.reviewBtnTextDone,
                            ]}
                          >
                            {state === 'creating'
                              ? '作成中…'
                              : state === 'done'
                                ? '作成済み'
                                : '解き直し'}
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              ) : null}
              {group.subjects.map((sg) => (
                <View key={sg.subject} style={styles.subjectBlock}>
                  <View style={styles.subjectHead}>
                    <Text style={styles.subjectName}>{sg.subject}</Text>
                    <Text style={styles.subjectTotal}>
                      {fmtScore(sg.totalScore)}/{fmtScore(sg.totalMax)}点・失点率{' '}
                      {pct(sg.lossRate)}
                    </Text>
                  </View>
                  {sg.items.map((item) => {
                    const rate = lossRate(item.max, item.score);
                    return (
                      <Pressable
                        key={item.id}
                        style={[
                          styles.itemRow,
                          { backgroundColor: lossTint(rate) },
                        ]}
                        onPress={() => openEdit(item)}
                        accessibilityLabel={`${item.subject} ${item.question} を編集`}
                      >
                        <View style={styles.itemMain}>
                          <Text
                            style={[
                              styles.itemQuestion,
                              item.question === TOTAL_QUESTION &&
                                styles.itemQuestionTotal,
                            ]}
                            numberOfLines={1}
                          >
                            {item.question}
                          </Text>
                          {item.field ? (
                            <Text style={styles.itemField} numberOfLines={1}>
                              {item.field}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={styles.itemScore}>
                          {fmtScore(item.score)}/{fmtScore(item.max)}点
                        </Text>
                        <Text style={styles.itemLoss}>{pct(rate)}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ))}
            </View>
          ))}
          <Text style={styles.hint}>行をタップすると編集・削除できます</Text>
        </>
      )}

      <Popup
        visible={formOpen}
        title={editingId ? '模試結果を編集' : '模試結果を追加'}
        onClose={() => setFormOpen(false)}
        wide
        closeVariant="icon"
      >
        <Fld label="模試の種類">
          <View style={styles.chipRow}>
            {MOCK_EXAM_KINDS.map((k) => {
              const on = kind === k;
              return (
                <Pressable
                  key={k}
                  style={[styles.chip, on && styles.chipOn]}
                  onPress={() => setKind(k)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {k}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Fld>
        <Fld label="模試名">
          <Input
            value={exam}
            onChangeText={setExam}
            placeholder="例: 東進 共通テスト本番レベル模試"
          />
          {formErrors.exam ? (
            <Text style={styles.errorText}>{formErrors.exam}</Text>
          ) : null}
        </Fld>
        <Fld label="日付">
          <DateField value={date} onChange={setDate} contextLabel="模試の日付" />
          {formErrors.date ? (
            <Text style={styles.errorText}>{formErrors.date}</Text>
          ) : null}
        </Fld>
        <Fld label="科目">
          <SubjectChips value={subject} onChange={setSubject} />
          {formErrors.subject ? (
            <Text style={styles.errorText}>{formErrors.subject}</Text>
          ) : null}
        </Fld>
        <Fld label="大問">
          <View style={styles.chipRow}>
            {QUESTION_PRESETS.map((q) => {
              const on = question === q;
              return (
                <Pressable
                  key={q}
                  style={[styles.chip, on && styles.chipOn]}
                  onPress={() => setQuestion(q)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {q}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Input
            value={QUESTION_PRESETS.includes(question) ? '' : question}
            onChangeText={setQuestion}
            placeholder="自由入力（例: リスニング）"
            style={{ marginTop: 8 }}
          />
          {formErrors.question ? (
            <Text style={styles.errorText}>{formErrors.question}</Text>
          ) : null}
        </Fld>
        <Fld label="分野（任意）">
          <View style={styles.chipRow}>
            <Pressable
              style={[styles.chip, field === '' && styles.chipOn]}
              onPress={() => setField('')}
              accessibilityRole="button"
              accessibilityState={{ selected: field === '' }}
            >
              <Text
                style={[styles.chipText, field === '' && styles.chipTextOn]}
              >
                未設定
              </Text>
            </Pressable>
            {officialCategoriesFor(kind, subject).map((f) => {
              const on = field === f;
              return (
                <Pressable
                  key={f}
                  style={[styles.chip, on && styles.chipOn]}
                  onPress={() => setField(on ? '' : f)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {f}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Input
            value={
              officialCategoriesFor(kind, subject).includes(field)
                ? ''
                : field
            }
            onChangeText={setField}
            placeholder="自由入力（チップに無い分野）"
            style={{ marginTop: 8 }}
          />
          <Text style={styles.fieldHint}>
            その模試の公式カテゴリ名で保存し、共通表示では学習指導要領の
            共通分野へ寄せます。未設定のまま保存できます。共通テストの
            数学・情報・理科基礎の小問集合は、大問でなく小問ごとに
            分けて入力すると分野が正確になります
          </Text>
        </Fld>
        <Fld label="配点・得点">
          <View style={styles.scoreRow}>
            <View style={styles.scoreField}>
              <Text style={styles.scoreLabel}>配点</Text>
              <UnitInput
                unit="点"
                value={maxText}
                onChangeText={setMaxText}
                keyboardType="decimal-pad"
                placeholder="100"
              />
              {formErrors.max ? (
                <Text style={styles.errorText}>{formErrors.max}</Text>
              ) : null}
            </View>
            <View style={styles.scoreField}>
              <Text style={styles.scoreLabel}>得点</Text>
              <UnitInput
                unit="点"
                value={scoreText}
                onChangeText={setScoreText}
                keyboardType="decimal-pad"
                placeholder="80"
              />
              {formErrors.score ? (
                <Text style={styles.errorText}>{formErrors.score}</Text>
              ) : null}
            </View>
          </View>
        </Fld>
        <Btn
          label={editingId ? '保存する' : '追加する'}
          variant="blue"
          onPress={save}
          style={{ marginTop: 16 }}
        />
        {editingId ? (
          <>
            <View style={styles.sep} />
            {confirmDelete ? (
              <DelConfirm
                text="この模試結果を削除しますか？"
                onCancel={() => setConfirmDelete(false)}
                onGo={deleteEditing}
              />
            ) : (
              <DelButton
                label="この結果を削除"
                onPress={() => setConfirmDelete(true)}
              />
            )}
          </>
        ) : null}
      </Popup>

      {!onToast && <Flash toast={localToast} />}
    </View>
  );
}

const styles = StyleSheet.create({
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
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  h3: {
    fontFamily: FONT,
    fontSize: 14.5,
    fontWeight: '700',
    color: C.ink,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.3)',
    backgroundColor: 'rgba(59,91,255,0.08)',
  },
  addBtnText: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: C.blue,
  },
  cacheNotice: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    marginTop: 8,
    lineHeight: 16,
  },
  centerBox: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
  },
  loadingText: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.slate,
  },
  empty: {
    fontFamily: FONT,
    fontSize: 13.5,
    color: C.slate,
    paddingVertical: 8,
    lineHeight: 22,
    textAlign: 'center',
  },
  weakBox: {
    marginTop: 12,
    padding: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(224,62,45,0.18)',
    backgroundColor: 'rgba(224,62,45,0.04)',
  },
  weakTitle: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '700',
    color: C.ink,
    marginBottom: 6,
  },
  weakRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 7,
  },
  weakRank: {
    fontFamily: FONT,
    fontSize: 16,
    fontWeight: '700',
    color: C.red,
    width: 18,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  weakMain: { flex: 1, minWidth: 0 },
  weakName: {
    fontFamily: FONT,
    fontSize: 13.5,
    fontWeight: '600',
    color: C.ink,
  },
  weakSub: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  weakPct: { color: C.red, fontWeight: '700' },
  reviewBtn: {
    minHeight: 34,
    paddingHorizontal: 13,
    borderRadius: 999,
    backgroundColor: 'rgba(59,91,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  reviewBtnDone: {
    backgroundColor: 'rgba(100,116,139,0.1)',
    borderColor: C.line12,
  },
  reviewBtnText: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '600',
    color: C.blue,
  },
  reviewBtnTextDone: { color: C.slate },
  group: { marginTop: 16 },
  groupHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: C.line12,
  },
  groupHeadMain: { flex: 1, minWidth: 0 },
  examName: {
    fontFamily: FONT,
    fontSize: 14.5,
    fontWeight: '700',
    color: C.ink,
  },
  examDate: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    marginTop: 1,
  },
  groupTotal: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '700',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  subjectBlock: { marginTop: 10 },
  subjectHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 6,
  },
  subjectName: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '700',
    color: C.ink,
  },
  subjectTotal: {
    fontFamily: FONT,
    fontSize: 11.5,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 5,
  },
  itemQuestion: {
    fontFamily: FONT,
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: C.ink,
  },
  itemQuestionTotal: { fontWeight: '700' },
  itemScore: {
    fontFamily: FONT,
    fontSize: 12.5,
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  itemLoss: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '700',
    color: C.ink,
    width: 44,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  hint: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.faint,
    marginTop: 12,
  },
  sectionTitle: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '700',
    color: C.ink,
    marginTop: 16,
    marginBottom: 8,
  },
  matrixScroll: { marginTop: 10 },
  matrixRow: { flexDirection: 'row', gap: 4, marginBottom: 4 },
  matrixLabelCell: {
    width: 118,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  matrixHeadText: {
    fontFamily: FONT,
    fontSize: 10.5,
    fontWeight: '600',
    color: C.slate,
  },
  matrixLabelText: {
    fontFamily: FONT,
    fontSize: 12,
    fontWeight: '600',
    color: C.ink,
  },
  matrixCell: {
    width: 84,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  matrixHeadDate: {
    fontFamily: FONT,
    fontSize: 11,
    fontWeight: '700',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  matrixHeadExam: {
    fontFamily: FONT,
    fontSize: 9.5,
    color: C.slate,
    textAlign: 'center',
    lineHeight: 12,
  },
  matrixDataCell: {
    borderRadius: 10,
    minHeight: 34,
  },
  matrixEmptyCell: { backgroundColor: 'rgba(100,116,139,0.07)' },
  matrixPct: {
    fontFamily: FONT,
    fontSize: 12.5,
    fontWeight: '700',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  matrixDash: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.faint,
  },
  matrixNote: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.slate,
    marginTop: 6,
    lineHeight: 16,
  },
  weakRankSub: { color: C.slate },
  weakBoxInGroup: { marginTop: 10 },
  itemMain: { flex: 1, minWidth: 0 },
  itemField: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.slate,
    marginTop: 1,
  },
  fieldHint: {
    fontFamily: FONT,
    fontSize: 11,
    color: C.slate,
    marginTop: 6,
    lineHeight: 16,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: C.glassBorder,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  chipOn: { backgroundColor: '#111827', borderColor: '#111827' },
  chipText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
  },
  chipTextOn: { color: '#fff' },
  scoreRow: { flexDirection: 'row', gap: 10 },
  scoreField: { flex: 1, minWidth: 0 },
  scoreLabel: {
    fontFamily: FONT,
    fontSize: 11.5,
    fontWeight: '500',
    color: C.slate,
    marginBottom: 6,
  },
  errorText: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.red,
    marginTop: 6,
    lineHeight: 17,
  },
  sep: {
    height: 1,
    backgroundColor: C.hair,
    marginTop: 18,
    marginBottom: 14,
  },
});
