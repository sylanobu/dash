import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_BASE } from './config';
import type { MockExamInput, MockExamItem } from './mockExam';
import { BUILD_DATE_ISO } from './version';

// ---------- 型（Worker の /api/data・/api/calendar の返却形状に一致） ----------
export interface DashTask {
  id: string;
  title: string;
  done: boolean;
  due: string | null;
  date: string | null;
  subject: string;
  material: string;
  materialId: string | null;
  parentId: string | null;
  parent?: string;
  est: number | null;
  created: string;
  hasChildren: boolean;
  overdueDays?: number;
  waitingAi?: boolean;
  free?: boolean;
}

export interface MonthResponse {
  ym: string;
  tasks: DashTask[];
  kadai: DashTask[];
}

export interface StatsDay {
  date: string;
  total: number;
  count: number;
  by: Record<string, number>;
  live?: boolean;
}

export interface StatsRecent {
  date: string;
  name: string;
  mat: string;
  min: number;
}

export interface StatsResponse {
  days: StatsDay[];
  today: string;
  recent: StatsRecent[];
}

export interface DashRecord {
  id: string;
  name: string;
  start: string | null;
  end: string | null;
  memo: string;
  materialId: string | null;
  material: string;
  /** 記録自身の科目（Phase 33。未設定は ""） */
  subject: string;
}

export interface DashData {
  today: string;
  todayTasks: DashTask[];
  kadai: DashTask[];
  openRecord: DashRecord | null;
  todayRecords: DashRecord[];
  streak: number;
  weekMinutes: number;
  materials: string[];
  taskOptions: string[];
  rangeFrom: string;
  rangeTo: string;
}

export interface CalRrule {
  freq: string;
  interval?: number;
  byday?: string[];
  until?: string | null;
  count?: number | null;
}

export interface CalEvent {
  href: string;
  uid: string;
  title: string;
  calendar: string;
  color: string;
  allDay: boolean;
  recurring: boolean;
  start: string;
  end: string;
  recId: string | null;
  calendarHref: string;
  location: string;
  url: string;
  notes: string;
  alarmMin: number | null;
  rrule: CalRrule | null;
}

export interface CalResponse {
  events: CalEvent[];
  /** shared = 本人が所有していない共有カレンダー（Worker が href 形式で判定。
   * 古いキャッシュ応答では欠けることがあり、その場合は prefs 側で href から補う） */
  calendars: { name: string; href: string; color: string; shared?: boolean }[];
}

// ---------- クライアント ----------
let token: string | null = null;
export function setApiToken(t: string | null) {
  token = t;
}

/** Phase 46: ウィジェット拡張へ認証を共有するために現在のトークンを返す */
export function getApiToken(): string | null {
  return token;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 取得失敗の分類（表示文言と自動リトライ判定に使う） */
export type FetchFailureKind = 'network' | 'server';

export interface FetchFailure {
  kind: FetchFailureKind;
  /** 表示用の補足（HTTP ステータス等） */
  detail?: string;
}

/**
 * 取得失敗を「通信断」と「サーバーエラー」に分ける。
 * サーバーから応答が返ったもの（ApiError）だけを server とし、
 * それ以外（fetch 自体の失敗・タイムアウト）は network とする。
 * 「オフライン」表示は network のときだけ出すための判定。
 */
export function classifyFetchFailure(e: unknown): FetchFailure {
  if (e instanceof ApiError) {
    return { kind: 'server', detail: `HTTP ${e.status}` };
  }
  return { kind: 'network' };
}

const REQUEST_TIMEOUT_MS = 20000;

async function request(path: string, init?: RequestInit): Promise<any> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  // 応答が返らないまま固まると画面が古い表示のまま止まるため、
  // 一定時間で打ち切って失敗として扱い、自動リトライへ回す
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      ...init,
      headers,
      signal: controller.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error('通信がタイムアウトしました');
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || `HTTP ${res.status}`);
  }
  return data;
}

export function get(path: string): Promise<any> {
  return request(path, { method: 'GET' });
}

export function post(path: string, body: unknown): Promise<any> {
  return request(path, { method: 'POST', body: JSON.stringify(body) });
}

/**
 * ErrorBoundary が捕まえたレンダー例外を Worker へ送る（実機例外の特定用）。
 * 例外直後は JS が不安定で送信が完了しないことがあるため、まず
 * AsyncStorage のキューへ残し、送信できた分だけ消す。次回起動・
 * フォアグラウンド復帰でも flushClientLogQueue が再送する。
 */
const CLIENT_LOG_QUEUE_KEY = 'dash_clientlog_queue_v1';
const CLIENT_LOG_QUEUE_MAX = 5;

interface ClientLogEntry {
  label: string;
  message: string;
  stack: string;
  build: string;
}

let flushingClientLog = false;

async function readClientLogQueue(): Promise<ClientLogEntry[]> {
  try {
    const raw = await AsyncStorage.getItem(CLIENT_LOG_QUEUE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is ClientLogEntry =>
        !!e &&
        typeof e === 'object' &&
        typeof (e as ClientLogEntry).message === 'string'
    );
  } catch {
    return [];
  }
}

/** キューに残った例外報告を送る（送れた分だけ消す） */
export async function flushClientLogQueue(): Promise<void> {
  if (flushingClientLog) return;
  flushingClientLog = true;
  try {
    const queue = await readClientLogQueue();
    if (!queue.length) return;
    const rest: ClientLogEntry[] = [];
    for (const entry of queue) {
      try {
        await post('/api/client-log', entry);
      } catch {
        rest.push(entry);
      }
    }
    await AsyncStorage.setItem(
      CLIENT_LOG_QUEUE_KEY,
      JSON.stringify(rest.slice(-CLIENT_LOG_QUEUE_MAX))
    ).catch(() => {});
  } catch {
    /* 報告の失敗でアプリを止めない */
  } finally {
    flushingClientLog = false;
  }
}

function enqueueClientLog(entry: ClientLogEntry): void {
  void (async () => {
    try {
      const queue = await readClientLogQueue();
      queue.push(entry);
      await AsyncStorage.setItem(
        CLIENT_LOG_QUEUE_KEY,
        JSON.stringify(queue.slice(-CLIENT_LOG_QUEUE_MAX))
      );
    } catch {
      /* 保存できなければ即時送信だけ試す */
    }
    await flushClientLogQueue();
  })().catch(() => {});
}

export function reportClientError(label: string, error: Error): void {
  enqueueClientLog({
    label,
    message: (error?.message ?? String(error)).slice(0, 500),
    stack: (error?.stack ?? '').slice(0, 4000),
    build: BUILD_DATE_ISO,
  });
}

/**
 * 起動したことを1件だけ報告する（報告経路自体が実機から届くかの確認用。
 * 例外が出たときに「報告が来ない」のか「例外自体が無い」のかを分ける）
 */
export function reportLaunchPing(): void {
  enqueueClientLog({
    label: 'launch',
    message: 'app launch',
    stack: '',
    build: BUILD_DATE_ISO,
  });
}

/** パスワード → トークン（Worker の /api/auth/login） */
export async function loginWithPassword(password: string): Promise<string> {
  const res = await fetch(API_BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) {
    throw new ApiError(res.status, 'パスワードが違います');
  }
  return data.token as string;
}

export function fetchData(): Promise<DashData> {
  return get('/api/data') as Promise<DashData>;
}

export function fetchCalendar(from: string, to: string): Promise<CalResponse> {
  return get(`/api/calendar?from=${from}&to=${to}`) as Promise<CalResponse>;
}

export function toggleTask(id: string, done: boolean): Promise<any> {
  return post('/api/toggle', { id, done });
}

export function recordStart(
  name: string,
  materialId?: string | null,
  subject?: string | null,
  taskId?: string | null
): Promise<any> {
  return post('/api/record/start', {
    name,
    ...(materialId ? { materialId } : {}),
    ...(subject ? { subject } : {}),
    // 科目が欠けたとき Worker がタスクの科目を引き直すための保険
    ...(taskId ? { taskId } : {}),
  });
}

export function recordStop(id: string, subject?: string | null): Promise<any> {
  return post('/api/record/stop', { id, ...(subject ? { subject } : {}) });
}

/** Web 版 moveEvent と同じペイロードで予定を移動する */
export function buildMovePayload(ev: CalEvent, ns: string, ne: string) {
  const r = ev.rrule;
  return {
    href: ev.href,
    // Phase 11 item 7: 繰り返し予定のドラッグは scope:'occurrence' で送る。
    // 'single' のままだと Worker がマスター編集として扱い、DTSTART 書き換えで
    // シリーズ全回が動いてしまう（単回変更がシリーズに漏れる）。
    // occStart は元の回開始（recId）= 上書きインスタンスのキー。
    scope: ev.recurring ? 'occurrence' : 'single',
    occStart: ev.recId || ev.start,
    title: ev.title,
    allDay: false,
    start: ns,
    end: ne,
    rrule: r
      ? {
          freq: r.freq,
          interval: Math.max(1, Number(r.interval) || 1),
          byday: r.freq === 'WEEKLY' ? r.byday : undefined,
          until: r.until || null,
          count: r.count || null,
        }
      : null,
    alarmMin: ev.alarmMin === undefined ? null : ev.alarmMin,
    location: ev.location || '',
    url: ev.url || '',
    notes: ev.notes || '',
  };
}

export function updateEvent(payload: unknown): Promise<any> {
  return post('/api/calendar/update', payload);
}

export function fetchMonth(ym: string): Promise<MonthResponse> {
  return get(`/api/month?ym=${ym}`) as Promise<MonthResponse>;
}

export function fetchStats(): Promise<StatsResponse> {
  return get('/api/stats') as Promise<StatsResponse>;
}

/** タイマー記録1件分（学習記録表「1日の記録」帯の素材） */
export interface RecordSheetSession {
  /** 開始（ISO・JST） */
  start: string;
  /** 終了（ISO・JST）。計測中は null */
  end: string | null;
  /** 教材名（未判定なら空） */
  mat: string;
  /** 記録名＝内容（タスク名など）。帯のラベルは「教材 | 内容」で組み立てる */
  name?: string;
  /** 科目（Phase 40: 帯バーの色分け用）。Worker が月間表と同じ規則
   * （記録自身の科目 → 教材の科目）で解決した5バケット
   * （英語・数学・国語・日本史・その他）。課題・未判定は null */
  subject?: string | null;
}

/** 学習記録DB（学校提出用・1日1行）の1日分。DB 由来の欄＋セッションを持つ */
export interface RecordSheetDay {
  date: string;
  dow: string;
  plan: string;
  tasks: string;
  deadlines: string;
  timeline: string;
  hours: number | null;
  reflection: string;
  /** 自己評価（○△×、Phase 26）。この値がある場合のみシートにマークが
   * 出る。自動判定フォールバックは廃止（ユーザー決定 2026-12-05） */
  eval?: string;
  wake: string;
  sleep: string;
  memo: string;
  /** その日（AM3:00〜翌AM3:00、記録日）に帰属するタイマー記録 */
  sessions?: RecordSheetSession[];
  /** 帯の背景スパン（計画カレンダー＝生活カレンダーの全イベント。
   * Worker が帯窓と重なる日ごとに返す。クライアント側で軸座標へ変換） */
  lifeSpans?: RecordSheetLifeSpan[];
}

export interface RecordSheetLifeSpan {
  start: string;
  end: string;
  title: string;
  /** 睡眠スパンか（Worker がタイトル「睡眠」で判定して付ける） */
  sleep?: boolean;
}

/** 週間記録DBの1週分（週様式の目標・目標学習時間・★1週間の振り返りの源） */
export interface RecordSheetWeek {
  /** 週開始日（月曜・YYYY-MM-DD） */
  monday: string;
  goal: string;
  targetHours: number | null;
  reflection: string;
  /** 週の自己評価（○△×、Phase 26）。"" = 未設定（マークは出ない。
   * 自動判定フォールバックは廃止 — ユーザー決定 2026-12-05） */
  eval?: string;
}

export interface RecordSheetResponse {
  from: string;
  to: string;
  days: RecordSheetDay[];
  /** その週（from の属する週）の週間記録。行が無い・読めない場合は null */
  week?: RecordSheetWeek | null;
  /** 週間記録DBを読めなかった理由（week が null のときだけ付く） */
  weekError?: string;
  /** 学習記録DBを読めなかった（欄は空で返る） */
  unavailable?: boolean;
}

export function fetchRecordSheet(
  from: string,
  to: string
): Promise<RecordSheetResponse> {
  return get(
    `/api/record-sheet?from=${from}&to=${to}`
  ) as Promise<RecordSheetResponse>;
}

/** 週間記録（目標・目標学習時間・週の振り返り）を保存する（Phase 24）。
 * 渡したフィールドだけを更新し、保存後の週データをそのまま返す */
export function saveSheetWeek(body: {
  monday: string;
  goal?: string;
  targetHours?: number | null;
  reflection?: string;
  /** 週の自己評価（Phase 26）。null = クリア、未指定 = 触れない */
  eval?: string | null;
}): Promise<{ ok: boolean; week: RecordSheetWeek | null }> {
  return post('/api/record-sheet/week', body) as Promise<{
    ok: boolean;
    week: RecordSheetWeek | null;
  }>;
}

/** 日次振り返りメモを保存する（Phase 24）。
 * Phase 26: 自己評価 eval も一緒に保存できる（null = クリア、未指定 = 触れない） */
export function saveSheetMemo(body: {
  date: string;
  memo: string;
  eval?: string | null;
}): Promise<{ ok: boolean }> {
  return post('/api/record-sheet/memo', body) as Promise<{ ok: boolean }>;
}

/** 月間学習計画表の1行（Phase 27）。実績・達成率は Worker が記録DBから
 * 計算した値（保存されない）。計画行が無い（週×科目）の実績は
 * supplementary=true の表示専用行として返る（id は null、編集不可） */
export interface MonthlySheetRow {
  id: string | null;
  /** 第1週〜第5週 */
  week: string;
  /** 日付範囲の開始（月曜・YYYY-MM-DD） */
  start: string;
  /** 日付範囲の終了（日曜・YYYY-MM-DD） */
  end: string;
  subject: string;
  content: string;
  targetHours: number | null;
  actualHours: number;
  /** 達成率（%。目標が無い行は null） */
  rate: number | null;
  /** 行の振り返り（月間記録DBに保存される） */
  reflection: string;
  supplementary: boolean;
}

/** 週ごとの「その他（課題・未判定）」欄（Phase 32）。科目を解決できない
 * セッション（課題・教材未判定）の実績で、計画行は無いため実績のみ */
export interface MonthlyOtherWeek {
  /** 第1週〜第5週 */
  week: string;
  /** 日付範囲の開始（月曜・YYYY-MM-DD） */
  start: string;
  /** 日付範囲の終了（日曜・YYYY-MM-DD） */
  end: string;
  /** 課題・未判定セッションの合計分数 */
  otherMin: number;
  /** otherMin を時間に直した表示値 */
  otherHours: number;
}

export interface MonthlySheetResponse {
  ym: string;
  /** 月間目標（月間記録DBの保存値。無ければ空） */
  goal: string;
  rows: MonthlySheetRow[];
  totals: { targetHours: number; actualHours: number; rate: number | null };
  /** 課題・未判定セッションの月間合計分数（その他欄の合計。月間合計の実績に含まれる） */
  otherMin: number;
  /** 週ごとのその他欄（otherMin が 0 の週も含む全週分） */
  otherWeeks: MonthlyOtherWeek[];
  error?: string;
  /** 取得失敗時に前回分を返した場合 true（error に理由） */
  stale?: boolean;
}

export function fetchMonthlySheet(ym: string): Promise<MonthlySheetResponse> {
  return get(`/api/monthly-sheet?ym=${ym}`) as Promise<MonthlySheetResponse>;
}

/** 計画行を編集する（Phase 27）。渡したフィールドだけを更新し、
 * 保存後の行とシート全体を返す。行の追加・削除や週/科目/日付範囲の
 * 変更はアプリでは行わない（月次 cron と Notion の担当） */
export function saveMonthlyRow(body: {
  id: string;
  content?: string;
  targetHours?: number | null;
  reflection?: string;
}): Promise<{
  ok: boolean;
  row: MonthlySheetRow | null;
  sheet: MonthlySheetResponse | null;
}> {
  return post('/api/monthly-sheet/row', body) as Promise<{
    ok: boolean;
    row: MonthlySheetRow | null;
    sheet: MonthlySheetResponse | null;
  }>;
}

/** 月間目標を保存する（Phase 27、月間記録DBへ upsert） */
export function saveMonthlyGoal(body: {
  ym: string;
  goal: string;
}): Promise<{ ok: boolean; ym: string; goal: string }> {
  return post('/api/monthly-sheet/goal', body) as Promise<{
    ok: boolean;
    ym: string;
    goal: string;
  }>;
}

export function kadaiAdd(body: {
  title: string;
  due: string;
  est: string;
  date: string;
  idempotencyKey?: string;
}): Promise<any> {
  return post('/api/kadai/add', body);
}

export function freetaskAdd(body: {
  title: string;
  date: string;
  est: string;
  idempotencyKey?: string;
}): Promise<any> {
  return post('/api/freetask/add', body);
}

export function taskSetDate(id: string, date: string): Promise<any> {
  return post('/api/task/setdate', { id, date });
}

export function taskDelete(id: string, undo?: boolean): Promise<any> {
  return post('/api/task/delete', undo ? { id, undo: true } : { id });
}

export function recordUpdate(body: {
  id: string;
  name: string;
  start: string;
  end: string;
  memo: string;
  /** Phase 33: 科目（undefined = 変更しない、null/"" = クリア） */
  subject?: string | null;
}): Promise<any> {
  return post('/api/record/update', body);
}

export function recordDelete(id: string): Promise<any> {
  return post('/api/record/delete', { id });
}

export function calendarAdd(payload: unknown): Promise<any> {
  return post('/api/calendar/add', payload);
}

export function calendarDelete(body: {
  href: string;
  scope: string;
  occStart: string;
}): Promise<any> {
  return post('/api/calendar/delete', body);
}

export function calendarCopy(href: string): Promise<any> {
  return post('/api/calendar/copy', { href });
}

// ---------- 模試カルテ（Worker /api/mock-exams） ----------
export type { MockExamInput, MockExamItem } from './mockExam';

export interface MockExamsResponse {
  ok: boolean;
  items: MockExamItem[];
}

/** 模試結果の一覧（date 降順、lossRate は 0〜1） */
export function getMockExams(): Promise<MockExamsResponse> {
  return get('/api/mock-exams') as Promise<MockExamsResponse>;
}

export function addMockExam(
  body: MockExamInput
): Promise<{ ok: boolean; item: MockExamItem }> {
  return post('/api/mock-exams/add', body) as Promise<{
    ok: boolean;
    item: MockExamItem;
  }>;
}

export function updateMockExam(
  body: MockExamInput & { id: string }
): Promise<{ ok: boolean; item: MockExamItem }> {
  return post('/api/mock-exams/update', body) as Promise<{
    ok: boolean;
    item: MockExamItem;
  }>;
}

export function deleteMockExam(id: string): Promise<{ ok: boolean }> {
  return post('/api/mock-exams/delete', { id }) as Promise<{ ok: boolean }>;
}

/** 解き直しタスクを作る（タイトルは Worker が reviewTaskTitle と同じ規則で付ける） */
export function createReviewTask(body: {
  subject: string;
  question: string;
  exam?: string;
  date?: string;
  est?: number;
}): Promise<{ ok: boolean; id: string; title: string }> {
  return post('/api/mock-exams/review-task', body) as Promise<{
    ok: boolean;
    id: string;
    title: string;
  }>;
}

// ---------- 予定フォーム（Web 版 formFromEvent / payloadFromForm と同一規則） ----------
export interface EventForm {
  calendarName: string;
  title: string;
  allDay: boolean;
  startDT: string; // "YYYY-MM-DDTHH:MM"
  endDT: string;
  startD: string; // "YYYY-MM-DD"
  endD: string;
  freq: string; // none | DAILY | WEEKLY | MONTHLY | YEARLY
  interval: string;
  byday: string[];
  untilMode: 'none' | 'date' | 'count';
  until: string;
  count: string;
  alarm: string; // "" = なし、それ以外は分数の文字列
  location: string;
  url: string;
  notes: string;
  /** 複数日まとめて追加（追加フォーム専用、Web 版 f.multi / f.multiDates） */
  multi: boolean;
  multiDates: string[];
}

export function formFromEvent(ev: CalEvent): EventForm {
  const r = ev.rrule || null;
  // 日跨ぎ予定の防御: 終了が「開始と同日のまま時刻だけ早い」形で返ってきた
  // 場合（23:00〜1:00 を同日で表現するデータ形状）、そのままでは終了<開始に
  // なって保存バリデーションで詰むため、終了を翌日に繰り上げる。
  let endRaw = String(ev.end).slice(0, 16);
  const startRaw = String(ev.start).slice(0, 16);
  if (
    !ev.allDay &&
    endRaw.slice(0, 10) === startRaw.slice(0, 10) &&
    endRaw < startRaw
  ) {
    endRaw = addDaysStr(endRaw.slice(0, 10), 1) + endRaw.slice(10);
  }
  return {
    calendarName: ev.calendar || '',
    title: ev.title || '',
    allDay: !!ev.allDay,
    startDT: startRaw,
    endDT: endRaw,
    startD: String(ev.start).slice(0, 10),
    endD: ev.allDay
      ? addDaysStr(String(ev.end).slice(0, 10), -1)
      : endRaw.slice(0, 10),
    freq: r ? r.freq : 'none',
    interval: String((r && r.interval) || 1),
    byday: (r && r.byday) || [],
    untilMode: r && r.until ? 'date' : r && r.count ? 'count' : 'none',
    until: (r && r.until) || '',
    count: String((r && r.count) || 7),
    alarm:
      ev.alarmMin === null || ev.alarmMin === undefined
        ? ''
        : String(ev.alarmMin),
    location: ev.location || '',
    url: ev.url || '',
    notes: ev.notes || '',
    multi: false,
    multiDates: [],
  };
}

export function payloadFromForm(f: EventForm) {
  const rrule =
    f.freq === 'none'
      ? null
      : {
          freq: f.freq,
          interval: Math.max(1, Number(f.interval) || 1),
          byday: f.freq === 'WEEKLY' ? f.byday : undefined,
          until: f.untilMode === 'date' && f.until ? f.until : null,
          count:
            f.untilMode === 'count'
              ? Math.max(1, Number(f.count) || 1)
              : null,
        };
  return {
    title: f.title.trim(),
    allDay: f.allDay,
    start: f.allDay ? f.startD : f.startDT,
    end: f.allDay ? addDaysStr(f.endD, 1) : f.endDT,
    rrule,
    alarmMin: f.alarm === '' ? null : Number(f.alarm),
    location: f.location,
    url: f.url,
    notes: f.notes,
  };
}

function addDaysStr(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d + n);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** タスクの表示名「教材 | タイトル」（Web 版 taskLabel と同じ規則） */
export function taskLabel(t: DashTask): string {
  const pre = t.material || t.parent || '';
  const title = t.title ?? '';
  return pre && !title.startsWith(pre) ? `${pre} | ${title}` : title;
}

const taskLabelCollator = new Intl.Collator('ja', { numeric: true });

/** 表示名「教材 | 内容」での名前順比較（教材名が先頭、同一教材内は内容名順） */
export function compareTaskLabel(a: DashTask, b: DashTask): number {
  return taskLabelCollator.compare(taskLabel(a), taskLabel(b));
}

/**
 * タスク表示順（本人決定 2026-12-10）: 未完了を名前順で上に、
 * 完了済みは最初から下に置く（完了済み内も名前順）。
 * 楽観更新で done が変われば即座にこの順へ並び直る。
 */
export function sortTasksForDisplay<T extends DashTask>(tasks: T[]): T[] {
  return [...tasks].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return compareTaskLabel(a, b);
  });
}

/** タイトルを「教材」と「本文」に分ける（Web 版 TaskRow の tmat/tsep 描き分け用） */
export function taskLabelParts(t: DashTask): { pre: string; title: string } {
  const pre = t.material || t.parent || '';
  const title = t.title ?? '';
  return pre && !title.startsWith(pre)
    ? { pre, title }
    : { pre: '', title };
}

/** 記録の表示名「教材 | 名前」 */
export function recordLabel(r: DashRecord): string {
  const name = r.name ?? '';
  return r.material && !name.startsWith(r.material)
    ? `${r.material} | ${name}`
    : name;
}

/** 記録名を「教材」と「本文」に分ける */
export function recordLabelParts(r: DashRecord): { pre: string; title: string } {
  const pre = r.material || '';
  const name = r.name ?? '';
  return pre && !name.startsWith(pre)
    ? { pre, title: name }
    : { pre: '', title: name };
}
