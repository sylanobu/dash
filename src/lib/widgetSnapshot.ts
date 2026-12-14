import type { CalEvent, DashData, DashRecord } from './api';
import { sortTasksForDisplay } from './api';
import { taskTodayJst } from './date';
import { isLifeBlock, toIsoLocal } from './lifeBlocks';
import type { TimerSession } from './timerSessionPlan';

/**
 * ウィジェットへ渡すスナップショットの純粋ロジック。
 * Swift 側 targets/widget/Snapshot.swift の DashSnapshot と形を一致させる。
 *
 * Phase 46 で version 2 へ: タスクに id / materialId / material / subject、
 * タイマーに recordId / taskId を追加（ウィジェット直接操作用）。
 * Swift 側は新フィールドを任意項目として読むため v1 スナップショットも読める。
 *
 * Phase 48 で version 3 へ: 実績分（actualMinutesToday）、完了件数、
 * 期限超過フラグ、タスクごとの実績分、直近の完了、教材別実績、
 * 明日・明後日の予定を追加。目安（est）は互換のため残すが表示には使わない。
 */

export interface WidgetTaskSnap {
  id: string;
  title: string;
  est: number;
  done: boolean;
  materialId: string | null;
  material: string;
  subject: string;
  /** Phase 48: 実施日が今日より前で未完了（期限超過） */
  overdue: boolean;
  /** Phase 48: このタスクの今日の実績分（記録DBのセッション合計） */
  elapsedMinutes: number;
}

/** Phase 48: 直近に完了したタスク（全完了画面・大の完了済み欄用） */
export interface WidgetRecentCompleted {
  id: string;
  title: string;
  material: string;
  elapsedMinutes: number;
}

/** Phase 48: 教材別の今日の実績（大の計測中画面用） */
export interface WidgetMaterialActual {
  material: string;
  minutes: number;
}

export type WidgetTimerSnap =
  | {
      state: 'running';
      materialName: string;
      /** 記録名（タスク名または自由入力） */
      name: string;
      materialId: string | null;
      material: string;
      subject: string;
      /** 現在区間の開始時刻 epoch ms */
      segmentStartedAtEpochMs: number;
      /** 完了済み区間の合計 ms */
      accumulatedMs: number;
      /** 旧フィールド（互換用。segmentStartedAtEpochMs と同じ） */
      startEpochMs: number;
      /** 旧フィールド（互換用。accumulatedMs / 1000） */
      accumulatedSeconds: number;
      /** 計測中記録の ID（未送信時は temp- で始まる一時 ID） */
      recordId: string;
      /** タスクから開始したタイマーの場合のタスク ID */
      taskId?: string;
    }
  | {
      state: 'paused';
      materialName: string;
      name: string;
      materialId: string | null;
      material: string;
      subject: string;
      segmentStartedAtEpochMs: number;
      /** 全区間の合計 ms（凍結した経過） */
      accumulatedMs: number;
      pausedAtEpochMs: number;
      startEpochMs: number;
      accumulatedSeconds: number;
      recordId: string;
      taskId?: string;
    }
  | { state: 'idle' };

export interface WidgetEventSnap {
  id: string;
  title: string;
  startISO: string;
  endISO: string;
  allDay: boolean;
  location?: string;
  calendarName: string;
}

export interface WidgetSnapshot {
  version: 3;
  /** JST の日付 "YYYY-MM-DD" */
  date: string;
  updatedAtEpochMs: number;
  tasks: WidgetTaskSnap[];
  remainingCount: number;
  remainingMinutes: number;
  totalMinutes: number;
  doneMinutes: number;
  /** Phase 48: 完了件数 */
  doneCount: number;
  /**
   * Phase 48: 今日の実績分（終了済み記録の合計）。
   * 計測中セグメントは含めない（Swift 側がライブ経過を足す）。
   */
  actualMinutesToday: number;
  /** Phase 48: 実績が読めたか（false の間は件数のみ表示し実績を出さない） */
  hasActualMinutes: boolean;
  /** Phase 48: 直近の完了タスク（新しい順、最大6件） */
  recentCompleted: WidgetRecentCompleted[];
  /** Phase 48: 教材別実績（多い順、最大3件） */
  materialActuals: WidgetMaterialActual[];
  timer: WidgetTimerSnap;
  /** Phase 46: 今日の予定（生活ブロック＝計画カレンダーは除く） */
  events: WidgetEventSnap[];
  /** Phase 48: 明日の予定（明日画面・ピーク用） */
  tomorrowEvents: WidgetEventSnap[];
  /** Phase 48: 明後日の予定（大のピーク用） */
  dayAfterEvents: WidgetEventSnap[];
  /** Phase 46: 試験カウントダウン */
  examName: string;
  examDateISO: string;
}

export const DEFAULT_EXAM_NAME = '共テ体験受験';
export const DEFAULT_EXAM_DATE = '2027-01-17';

export function normalizeExamCountdown(exam?: {
  name?: string;
  date?: string;
}): { name: string; date: string } {
  const name = exam?.name?.trim() ? exam.name.trim() : DEFAULT_EXAM_NAME;
  const date =
    exam?.date && /^\d{4}-\d{2}-\d{2}$/.test(exam.date) &&
    !Number.isNaN(Date.parse(`${exam.date}T00:00:00+09:00`))
      ? exam.date
      : DEFAULT_EXAM_DATE;
  return { name, date };
}

/**
 * 指定日の予定をウィジェット用に整える（Phase 48 で一般化）。
 * 表示設定で非表示のカレンダーは除き、その日と重なる予定だけを
 * 終日→開始時刻順に並べて最大16件。生活ブロック（計画カレンダー）は
 * includeLifeBlocks が true のときだけ含める（設定トグル、既定 OFF）。
 * 終日の重複（同じ題名＋同じ日）は1件に寄せる（共有カレンダーの
 * 二重表示対策。Phase 48 の既知バグ修正）。
 */
export function buildEventsForDay(
  events: CalEvent[],
  day: string,
  hiddenNames: string[] = [],
  includeLifeBlocks = false
): WidgetEventSnap[] {
  const hidden = new Set(hiddenNames);
  const dayStart = Date.parse(`${day}T00:00:00+09:00`);
  const dayEnd = dayStart + 86400000;
  const picked = events
    .filter((ev) => (includeLifeBlocks || !isLifeBlock(ev)) && !hidden.has(ev.calendar))
    .map((ev) => {
      const startISO = toIsoLocal(ev.start);
      let endISO = toIsoLocal(ev.end);
      const startMs = Date.parse(startISO);
      let endMs = Date.parse(endISO);
      if (Number.isNaN(startMs)) return null;
      if (Number.isNaN(endMs) || endMs <= startMs) {
        endMs = startMs + 86400000;
        endISO = toIsoLocal(new Date(endMs).toISOString().slice(0, 10));
      }
      if (!(startMs < dayEnd && endMs > dayStart)) return null;
      return {
        snap: {
          id: `${ev.href}|${ev.recId || ev.start}`,
          title: ev.title,
          startISO,
          endISO,
          allDay: ev.allDay,
          ...(ev.location ? { location: ev.location } : {}),
          calendarName: ev.calendar,
        } as WidgetEventSnap,
        startMs,
      };
    })
    .filter((x): x is { snap: WidgetEventSnap; startMs: number } => x !== null);
  picked.sort((a, b) => {
    if (a.snap.allDay !== b.snap.allDay) return a.snap.allDay ? -1 : 1;
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.snap.title.localeCompare(b.snap.title, 'ja');
  });
  const seenAllDay = new Set<string>();
  const deduped = picked.filter(({ snap }) => {
    if (!snap.allDay) return true;
    const key = `${snap.title}|${snap.startISO.slice(0, 10)}`;
    if (seenAllDay.has(key)) return false;
    seenAllDay.add(key);
    return true;
  });
  return deduped.slice(0, 16).map((x) => x.snap);
}

/** 今日の予定（buildEventsForDay の互換ラッパー） */
export function buildEventsForWidget(
  events: CalEvent[],
  today: string,
  hiddenNames: string[] = [],
  includeLifeBlocks = false
): WidgetEventSnap[] {
  return buildEventsForDay(events, today, hiddenNames, includeLifeBlocks);
}

/** "YYYY-MM-DD" に日数を足す（JST の暦日演算） */
export function addDaysYmd(ymd: string, days: number): string {
  const ms = Date.parse(`${ymd}T00:00:00+09:00`) + days * 86400000;
  const d = new Date(ms + 9 * 3600000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/**
 * 計測中記録からタイマー状態を作る（セッションが無い場合の経路）。
 * taskId はタスク開始タイマーの対応付け（Live Activity の「完了」ボタン用）。
 */
export function timerSnapFromRecord(
  rec: DashRecord | null,
  taskId?: string
): WidgetTimerSnap {
  if (!rec || !rec.start) return { state: 'idle' };
  const ms = Date.parse(rec.start);
  if (Number.isNaN(ms)) return { state: 'idle' };
  return {
    state: 'running',
    materialName: rec.material || rec.name || '学習',
    name: rec.name || '学習',
    materialId: rec.materialId ?? null,
    // タスク自体が教材の記録は教材名＝記録名。ウィジェットのタイマー
    // 表示で同じ名前が2行に重ならないよう教材側は空にする
    // （教材名は materialName に残る）
    material: rec.material && rec.material !== rec.name ? rec.material : '',
    subject: rec.subject || '',
    segmentStartedAtEpochMs: ms,
    accumulatedMs: 0,
    startEpochMs: ms,
    accumulatedSeconds: 0,
    recordId: rec.id,
    ...(taskId ? { taskId } : {}),
  };
}

/** タイマーセッション（一時停止対応）からタイマー状態を作る */
export function timerSnapFromSession(
  session: TimerSession
): WidgetTimerSnap {
  const base = {
    materialName: session.material || session.name || '学習',
    name: session.name || '',
    materialId: session.materialId,
    // タスク自体が教材のセッションは教材名＝タスク名。ウィジェットの
    // タイマー表示で同じ名前が2行に重ならないよう教材側は空にする
    // （セッション側の教材名は保持し、取り込み時に復元する）
    material:
      session.material && session.material !== session.name
        ? session.material
        : '',
    subject: session.subject,
    segmentStartedAtEpochMs: session.segmentStartedAtMs,
    accumulatedMs: session.accumulatedMs,
    startEpochMs: session.segmentStartedAtMs,
    accumulatedSeconds: session.accumulatedMs / 1000,
    recordId: session.recordId,
    ...(session.taskId ? { taskId: session.taskId } : {}),
  };
  if (session.state === 'paused') {
    return {
      ...base,
      state: 'paused',
      pausedAtEpochMs: session.pausedAtMs ?? session.updatedAtMs,
    };
  }
  return { ...base, state: 'running' };
}

/**
 * 計測中記録がどの今日のタスクから開始されたかを引く。
 * タスク開始は name=タスク名・materialId=教材 ID で記録を作るため、
 * 両方が一致するタスクを対応付ける（フリー開始は undefined）。
 */
export function taskIdForRecord(
  data: DashData | null,
  rec: DashRecord | null
): string | undefined {
  if (!data || !rec) return undefined;
  const hit = data.todayTasks.find(
    (t) =>
      t.title === rec.name &&
      // 元教材が無いタスクはタスク自体が教材になるため、記録の教材 ID
      // がタスク ID と一致する場合も同じタスクとみなす
      ((t.materialId ?? null) === (rec.materialId ?? null) ||
        t.id === rec.materialId)
  );
  return hit?.id;
}

/** 記録1件の実績分（終了済みのみ。計測中は 0） */
function recordMinutes(rec: DashRecord): number {
  if (!rec.start || !rec.end) return 0;
  const s = Date.parse(rec.start);
  const e = Date.parse(rec.end);
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return 0;
  return (e - s) / 60000;
}

export function buildWidgetSnapshot(
  data: DashData | null,
  rec: DashRecord | null,
  nowMs: number,
  events: WidgetEventSnap[] = [],
  session: TimerSession | null = null,
  exam?: { name?: string; date?: string },
  tomorrowEvents: WidgetEventSnap[] = [],
  dayAfterEvents: WidgetEventSnap[] = []
): WidgetSnapshot {
  const today = data?.today ?? taskTodayJst();
  const records = data?.todayRecords ?? [];
  // Phase 48: 実績は記録DBのセッションから数える（目安ベースの旧 doneMinutes とは別）
  const actualMinutesToday = Math.round(
    records.reduce((s, r) => s + recordMinutes(r), 0)
  );
  const taskElapsed = (title: string, materialId: string | null): number =>
    Math.round(
      records
        .filter(
          (r) => r.name === title && (r.materialId ?? null) === (materialId ?? null)
        )
        .reduce((s, r) => s + recordMinutes(r), 0)
    );
  // 表示順はアプリ一覧と同じ規則: 未完了を名前順で上に、完了済みは下。
  // 一覧は30件までだが、残件数・バッジ・目安合計は全件で数える
  // （30件で切ると40件の日はバッジが30で止まってしまう）。
  const allTasks: WidgetTaskSnap[] = sortTasksForDisplay(
    data?.todayTasks ?? []
  ).map((t) => {
      // 元教材が無ければタスク自体が教材になる（記録作成時の解決と
      // そろえる。親ページは教材ではないため付けない。フリータスクも
      // 同じ。一覧の教材表示は従来どおり親名を出すため material は
      // 変えず、教材 ID だけ寄せる）
      const effMaterialId =
        t.materialId ?? (t.id && !t.id.startsWith('temp-') ? t.id : null);
      return {
        id: t.id,
        title: t.title,
        est: t.est ?? 0,
        done: t.done,
        materialId: effMaterialId,
        material: t.material || t.parent || '',
        subject: t.subject || '',
        overdue: !t.done && !!t.date && t.date < today,
        elapsedMinutes: taskElapsed(t.title, effMaterialId),
      };
    });
  const tasks = allTasks.slice(0, 30);
  const remaining = allTasks.filter((t) => !t.done);
  const sum = (xs: WidgetTaskSnap[]) => xs.reduce((s, t) => s + (t.est || 0), 0);
  // 直近の完了: そのタスクの最後の記録の終了時刻が新しい順
  const lastEndFor = (title: string, materialId: string | null): number =>
    records
      .filter(
        (r) => r.name === title && (r.materialId ?? null) === (materialId ?? null) && r.end
      )
      .reduce((m, r) => Math.max(m, Date.parse(r.end as string) || 0), 0);
  const recentCompleted: WidgetRecentCompleted[] = allTasks
    .filter((t) => t.done)
    .sort(
      (a, b) =>
        lastEndFor(b.title, b.materialId) - lastEndFor(a.title, a.materialId)
    )
    .slice(0, 6)
    .map((t) => ({
      id: t.id,
      title: t.title,
      material: t.material,
      elapsedMinutes: t.elapsedMinutes,
    }));
  const byMaterial = new Map<string, number>();
  for (const r of records) {
    const min = recordMinutes(r);
    if (min <= 0) continue;
    const key = r.material || r.name || '学習';
    byMaterial.set(key, (byMaterial.get(key) ?? 0) + min);
  }
  const materialActuals: WidgetMaterialActual[] = [...byMaterial.entries()]
    .map(([material, minutes]) => ({ material, minutes: Math.round(minutes) }))
    .sort((a, b) => b.minutes - a.minutes)
    .slice(0, 3);
  return {
    version: 3,
    date: today,
    updatedAtEpochMs: nowMs,
    tasks,
    remainingCount: remaining.length,
    remainingMinutes: sum(remaining),
    totalMinutes: sum(allTasks),
    doneMinutes: sum(allTasks.filter((t) => t.done)),
    doneCount: allTasks.filter((t) => t.done).length,
    actualMinutesToday,
    hasActualMinutes: data !== null,
    recentCompleted,
    materialActuals,
    timer: session
      ? timerSnapFromSession(session)
      : timerSnapFromRecord(rec, taskIdForRecord(data, rec)),
    events,
    tomorrowEvents,
    dayAfterEvents,
    examName: normalizeExamCountdown(exam).name,
    examDateISO: normalizeExamCountdown(exam).date,
  };
}

/** スナップショットの日付が今日（JST）と違うか（ウィジェット側と同じ判定） */
export function isSnapshotStale(snapDate: string, today: string): boolean {
  return snapDate !== today;
}

/** 目安時間の表示（Swift 側 formatMinutesJa と同じ規則） */
export function formatMinutesJa(minutes: number): string {
  if (minutes <= 0) return '0分';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}分`;
  if (m === 0) return `${h}時間`;
  return `${h}時間${m}分`;
}
