import type { CalEvent, CalResponse, CalRrule } from './api';
import { pad } from './date';

/**
 * Phase 44: EventKit（expo-calendar）⇔ アプリのカレンダーモデル変換。
 * ネイティブモジュールに依存しない純関数だけを置き、Node の単体検証で
 * そのまま使えるようにする（実モジュール呼び出しは eventKit.ts）。
 *
 * 対応関係:
 * - CalEvent.href = `ek:<EKEvent.eventIdentifier>`（シリーズ単位で安定。
 *   切り離し回は自身の identifier を持つ）
 * - CalEvent.recId = EKEvent.occurrenceDate（元の回開始。RECURRENCE-ID 相当）
 * - CalEvent.calendarHref = `ek:<EKCalendar.calendarIdentifier>`
 * - 時刻は Worker 返却と同じ JST ISO（"YYYY-MM-DDTHH:MM:SS+09:00"）へ正規化
 */

export const EK_PREFIX = 'ek:';

export type EventKitPermission =
  | 'granted'
  /** iOS 17+ の「追加のみ」許可。読み取り・編集ができないため連携には使えない */
  | 'writeOnly'
  | 'denied'
  | 'undetermined'
  | 'unavailable';

export function isEventKitHref(href: string | null | undefined): boolean {
  return !!href && href.startsWith(EK_PREFIX);
}

export function ekIdOf(href: string): string {
  return href.slice(EK_PREFIX.length);
}

/** expo-calendar の Event 相当（構造型。実オブジェクトもモックも受ける） */
export interface EkEventLike {
  id: string;
  calendarId: string;
  title: string;
  startDate: string | Date;
  endDate: string | Date;
  allDay: boolean;
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  alarms?: { relativeOffset?: number; absoluteDate?: string | Date }[] | null;
  recurrenceRule?: EkRecurrenceRuleLike | null;
  isDetached?: boolean;
  originalStartDate?: string | Date | null;
}

export interface EkRecurrenceRuleLike {
  frequency: string;
  interval?: number;
  endDate?: string | Date | null;
  occurrence?: number | null;
  daysOfTheWeek?: { dayOfTheWeek: number; weekNumber?: number }[];
  daysOfTheMonth?: number[];
}

export interface EkCalendarLike {
  id: string;
  title: string;
  color?: string;
  allowsModifications?: boolean;
  type?: string;
}

// ---------- 日時変換（JST 固定） ----------

function toDate(v: string | Date): Date {
  return v instanceof Date ? v : new Date(v);
}

/** 絶対時刻 → JST の "YYYY-MM-DDTHH:MM:SS+09:00" */
export function toJstIso(v: string | Date): string {
  const d = new Date(toDate(v).getTime() + 9 * 3600 * 1000);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`
  );
}

/** 絶対時刻 → JST の "YYYY-MM-DD" */
export function toJstYmd(v: string | Date): string {
  return toJstIso(v).slice(0, 10);
}

/**
 * アプリ側の日時文字列（"YYYY-MM-DD" / "YYYY-MM-DDTHH:MM" / ISO）→ Date。
 * タイムゾーン指定が無いものは JST の壁時計として解釈する。
 */
export function parseAppDateTime(s: string): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00+09:00`);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return new Date(`${s}:00+09:00`);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return new Date(`${s}+09:00`);
  return new Date(s);
}

// ---------- 繰り返しルール変換 ----------

const FREQ_TO_EK: Record<string, string> = {
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  YEARLY: 'yearly',
};
const EK_TO_FREQ: Record<string, string> = {
  daily: 'DAILY',
  weekly: 'WEEKLY',
  monthly: 'MONTHLY',
  yearly: 'YEARLY',
};
const BYDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']; // index+1 = DayOfTheWeek

export function ekRuleToCalRrule(
  rule: EkRecurrenceRuleLike | null | undefined
): CalRrule | null {
  if (!rule) return null;
  const freq = EK_TO_FREQ[rule.frequency] || 'DAILY';
  const out: CalRrule = {
    freq,
    interval: Math.max(1, Number(rule.interval) || 1),
    until: null,
    count: null,
  };
  if (freq === 'WEEKLY' && rule.daysOfTheWeek?.length) {
    out.byday = rule.daysOfTheWeek
      .map((d) => BYDAY_CODES[d.dayOfTheWeek - 1])
      .filter(Boolean);
  }
  if (rule.endDate) out.until = toJstYmd(rule.endDate);
  else if (rule.occurrence) out.count = rule.occurrence;
  return out;
}

export function calRruleToEkRule(
  rrule: CalRrule | null | undefined
): EkRecurrenceRuleLike | null {
  if (!rrule) return null;
  const out: EkRecurrenceRuleLike = {
    frequency: FREQ_TO_EK[rrule.freq] || 'daily',
    interval: Math.max(1, Number(rrule.interval) || 1),
  };
  if (rrule.freq === 'WEEKLY' && rrule.byday?.length) {
    out.daysOfTheWeek = rrule.byday
      .map((c) => BYDAY_CODES.indexOf(c) + 1)
      .filter((n) => n >= 1)
      .map((dayOfTheWeek) => ({ dayOfTheWeek }));
  }
  if (rrule.until) {
    // ICS の UNTIL（日付）はその日いっぱいまで含む。EK の endDate は
    // 開始時刻が endDate 以内の回を含むため、JST のその日の終わりにする
    out.endDate = new Date(`${rrule.until}T23:59:59+09:00`);
  } else if (rrule.count) {
    out.occurrence = rrule.count;
  }
  return out;
}

// ---------- アラーム変換 ----------

/** EK alarms → alarmMin（開始の何分前か。相対アラームのみ対象）。
 * expo-calendar の relativeOffset は「分」単位（ネイティブ側で秒へ換算される） */
export function ekAlarmsToAlarmMin(
  alarms: EkEventLike['alarms']
): number | null {
  if (!alarms?.length) return null;
  for (const a of alarms) {
    if (typeof a.relativeOffset === 'number') {
      const v = Math.round(-a.relativeOffset);
      return v === 0 ? 0 : v;
    }
  }
  return null;
}

export function alarmMinToEkAlarms(
  alarmMin: number | null | undefined
): { relativeOffset: number }[] {
  if (alarmMin == null) return [];
  return [{ relativeOffset: -alarmMin }];
}

// ---------- カレンダー / 予定変換 ----------

/**
 * EventKit カレンダーが「共有（他者所有）」扱いか。
 * Worker 経路は href 形式で判定するが、EventKit には所有判定 API が無いため
 * 購読・誕生日・編集不可を共有扱いとする（表示可否は名前キー prefs が
 * 両経路で共通のため、明示トグル済みのカレンダーは経路によらず一致する）。
 */
export function ekCalendarIsShared(cal: EkCalendarLike): boolean {
  if (cal.type === 'subscribed' || cal.type === 'birthdays') return true;
  return cal.allowsModifications === false;
}

export function normalizeEkColor(color: string | undefined): string {
  if (color && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(color)) return color;
  return '#8A94A6';
}

export function ekCalendarToCalCalendar(cal: EkCalendarLike): {
  name: string;
  href: string;
  color: string;
  shared: boolean;
} {
  return {
    name: cal.title,
    href: EK_PREFIX + cal.id,
    color: normalizeEkColor(cal.color),
    shared: ekCalendarIsShared(cal),
  };
}

export function ekEventToCalEvent(
  ev: EkEventLike,
  calendarsById: Map<string, EkCalendarLike>,
  seriesRrule?: CalRrule | null
): CalEvent {
  const cal = calendarsById.get(ev.calendarId);
  const recurring = !!ev.recurrenceRule || !!ev.isDetached;
  const start = toJstIso(ev.startDate);
  const end = toJstIso(ev.endDate);
  const rrule = ev.recurrenceRule
    ? ekRuleToCalRrule(ev.recurrenceRule)
    : seriesRrule ?? null;
  return {
    href: EK_PREFIX + ev.id,
    uid: ev.id,
    title: ev.title || '',
    calendar: cal?.title || '',
    color: normalizeEkColor(cal?.color),
    allDay: !!ev.allDay,
    recurring,
    start,
    end,
    recId: recurring
      ? toJstIso(ev.originalStartDate ?? ev.startDate)
      : null,
    calendarHref: EK_PREFIX + ev.calendarId,
    location: ev.location || '',
    url: ev.url || '',
    notes: ev.notes || '',
    alarmMin: ekAlarmsToAlarmMin(ev.alarms),
    rrule,
  };
}

/**
 * 取得結果一式を CalResponse へ。切り離し回（isDetached）は自身の
 * recurrenceRule を持たないことがあるため、同カレンダー内の繰り返し
 * シリーズからタイトル一致でルールを補う（シリーズ編集フォームの
 * 初期値が「繰り返しなし」になる事故を防ぐ）。
 */
export function ekEventsToCalResponse(
  calendars: EkCalendarLike[],
  events: EkEventLike[]
): CalResponse {
  return ekEventsToCalResponsePaired(calendars, events).resp;
}

/**
 * 変換結果と元の EKEvent オブジェクトの対応表も返す版。
 * 変換側で開始順にソートするため、呼び出し側が配列 index で対応付けると
 * 順序がずれて別予定のオブジェクトを掴む事故になる。対応は必ずこの
 * ペアで取ること。
 */
export function ekEventsToCalResponsePaired(
  calendars: EkCalendarLike[],
  events: EkEventLike[]
): { resp: CalResponse; pairs: { mapped: CalEvent; raw: EkEventLike }[] } {
  const byId = new Map(calendars.map((c) => [c.id, c]));
  const seriesRules = new Map<string, CalRrule>();
  for (const ev of events) {
    if (ev.recurrenceRule) {
      seriesRules.set(
        `${ev.calendarId}|${ev.title}`,
        ekRuleToCalRrule(ev.recurrenceRule) as CalRrule
      );
    }
  }
  const pairs = events.map((ev) => {
    const supplement =
      ev.isDetached && !ev.recurrenceRule
        ? seriesRules.get(`${ev.calendarId}|${ev.title}`) ?? null
        : null;
    return { mapped: ekEventToCalEvent(ev, byId, supplement), raw: ev };
  });
  pairs.sort((a, b) =>
    a.mapped.start < b.mapped.start ? -1 : a.mapped.start > b.mapped.start ? 1 : 0
  );
  return {
    resp: {
      events: pairs.map((p) => p.mapped),
      calendars: calendars.map(ekCalendarToCalCalendar),
    },
    pairs,
  };
}

// ---------- 書き込みペイロード変換 ----------

/** Worker 向けペイロード（payloadFromForm / buildMovePayload の形） */
export interface CalWritePayload {
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  rrule?: CalRrule | null;
  alarmMin?: number | null;
  location?: string;
  url?: string;
  notes?: string;
  calendarHref?: string;
  scope?: string;
  occStart?: string;
  href?: string;
}

export interface EkEventDetails {
  title: string;
  startDate: Date;
  endDate: Date;
  allDay: boolean;
  location: string;
  notes: string;
  url: string;
  alarms: { relativeOffset: number }[];
  recurrenceRule: EkRecurrenceRuleLike | null;
  timeZone: string;
}

export function payloadToEkDetails(p: CalWritePayload): EkEventDetails {
  return {
    title: p.title || '',
    startDate: parseAppDateTime(p.start),
    endDate: parseAppDateTime(p.end),
    allDay: !!p.allDay,
    location: p.location || '',
    notes: p.notes || '',
    url: p.url || '',
    alarms: alarmMinToEkAlarms(p.alarmMin),
    recurrenceRule: calRruleToEkRule(p.rrule),
    timeZone: 'Asia/Tokyo',
  };
}
