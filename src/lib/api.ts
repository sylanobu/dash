import { API_BASE } from './config';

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
  calendars: { name: string; href: string; color: string }[];
}

// ---------- クライアント ----------
let token: string | null = null;
export function setApiToken(t: string | null) {
  token = t;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request(path: string, init?: RequestInit): Promise<any> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(API_BASE + path, { ...init, headers });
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

export function recordStart(name: string, materialId?: string | null): Promise<any> {
  return post('/api/record/start', {
    name,
    ...(materialId ? { materialId } : {}),
  });
}

export function recordStop(id: string): Promise<any> {
  return post('/api/record/stop', { id });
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

/** 学習記録DB（学校提出用・1日1行）の1日分。DB 由来の欄だけを持つ */
export interface RecordSheetDay {
  date: string;
  dow: string;
  plan: string;
  tasks: string;
  deadlines: string;
  timeline: string;
  hours: number | null;
  reflection: string;
  wake: string;
  sleep: string;
  memo: string;
}

export interface RecordSheetResponse {
  from: string;
  to: string;
  days: RecordSheetDay[];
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

export function kadaiAdd(body: {
  title: string;
  due: string;
  est: string;
  date: string;
}): Promise<any> {
  return post('/api/kadai/add', body);
}

export function freetaskAdd(body: {
  title: string;
  date: string;
  est: string;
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
  return pre && !t.title.startsWith(pre) ? `${pre} | ${t.title}` : t.title;
}

/** タイトルを「教材」と「本文」に分ける（Web 版 TaskRow の tmat/tsep 描き分け用） */
export function taskLabelParts(t: DashTask): { pre: string; title: string } {
  const pre = t.material || t.parent || '';
  return pre && !t.title.startsWith(pre)
    ? { pre, title: t.title }
    : { pre: '', title: t.title };
}

/** 記録の表示名「教材 | 名前」 */
export function recordLabel(r: DashRecord): string {
  return r.material && !r.name.startsWith(r.material)
    ? `${r.material} | ${r.name}`
    : r.name;
}

/** 記録名を「教材」と「本文」に分ける */
export function recordLabelParts(r: DashRecord): { pre: string; title: string } {
  const pre = r.material || '';
  return pre && !r.name.startsWith(pre)
    ? { pre, title: r.name }
    : { pre: '', title: r.name };
}
