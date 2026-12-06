import type {
  Frequency,
  ModifiableEventProperties,
  RecurrenceRule,
} from 'expo-calendar';
import type { CalEvent, CalResponse } from './api';
import {
  CalWritePayload,
  EK_PREFIX,
  EkEventDetails,
  EkRecurrenceRuleLike,
  EventKitPermission,
  ekEventsToCalResponse,
  ekIdOf,
  parseAppDateTime,
  payloadToEkDetails,
  toJstIso,
} from './eventKitMap';

export type { EventKitPermission };

/**
 * Phase 44: EventKit（expo-calendar）経由のカレンダー読み書き。
 *
 * - モジュールは遅延 require + try/catch で読む。Expo Go では
 *   expo-calendar がスタブ（呼び出しで throw）になるため、権限プローブの
 *   失敗を「利用不可」として Worker CalDAV 経路へフォールバックする。
 * - 取得した ExpoCalendarEvent オブジェクトは identity キーで保持し、
 *   編集・削除はそのオブジェクト（span 付き）に対して行う。
 *   span の意味論はネイティブ実装で確認済み:
 *   update/delete は span ?? .thisEvent、getOccurrenceSync({futureEvents})
 *   が .futureEvents を付ける。originalStartDate = EKEvent.occurrenceDate。
 */

type CalendarModule = typeof import('expo-calendar');
type EkEvent = InstanceType<CalendarModule['ExpoCalendarEvent']>;

let modCache: CalendarModule | null | undefined;
function calModule(): CalendarModule | null {
  if (modCache !== undefined) return modCache;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    modCache = require('expo-calendar') as CalendarModule;
  } catch {
    modCache = null;
  }
  return modCache;
}

export async function getEventKitPermission(): Promise<EventKitPermission> {
  const m = calModule();
  if (!m) return 'unavailable';
  try {
    const r = await m.getCalendarPermissions();
    if (r.granted) return 'granted';
    return r.status === 'denied' ? 'denied' : 'undetermined';
  } catch {
    return 'unavailable';
  }
}

export async function requestEventKitPermission(): Promise<EventKitPermission> {
  const m = calModule();
  if (!m) return 'unavailable';
  try {
    const r = await m.requestCalendarPermissions();
    if (r.granted) return 'granted';
    return r.status === 'denied' ? 'denied' : 'undetermined';
  } catch {
    return 'unavailable';
  }
}

// ---------- 取得 ----------

/** identity（href|recId）→ 取得済み ExpoCalendarEvent（編集・削除の対象解決用） */
const occurrenceCache = new Map<string, EkEvent>();

function cacheKey(ev: CalEvent): string {
  return ev.recId ? `${ev.href}|${ev.recId}` : ev.href;
}

export async function fetchEventKitCalendar(
  from: string,
  to: string
): Promise<CalResponse> {
  const m = calModule();
  if (!m) throw new Error('EventKit is unavailable');
  const calendars = await m.getCalendars(m.EntityTypes.EVENT);
  const start = parseAppDateTime(from);
  // to は日付（含む）。その日の終わりまでを対象にする
  const end = new Date(parseAppDateTime(to).getTime() + 24 * 3600 * 1000);
  const events = await m.listEvents(
    calendars.map((c) => c.id),
    start,
    end
  );
  const resp = ekEventsToCalResponse(calendars, events);
  // 取得範囲のオブジェクトを差し替える（範囲外の古い参照は残す）
  const freshKeys = new Set<string>();
  resp.events.forEach((mapped, i) => {
    const key = cacheKey(mapped);
    freshKeys.add(key);
    occurrenceCache.set(key, events[i]);
  });
  for (const key of Array.from(occurrenceCache.keys())) {
    if (freshKeys.has(key)) continue;
    // 範囲外（取得範囲と重ならない日付）の参照は保持する
    const recId = key.split('|')[1];
    const d = (recId || '').slice(0, 10);
    if (d && from <= d && d <= to) occurrenceCache.delete(key);
  }
  return resp;
}

// ---------- 対象回（occurrence）の解決 ----------

function occurrenceMatches(obj: EkEvent, ev: CalEvent): boolean {
  const occ = obj.originalStartDate
    ? toJstIso(obj.originalStartDate as string)
    : null;
  if (ev.recId) return occ === ev.recId;
  return toJstIso(obj.startDate as string) === ev.start;
}

async function resolveOccurrence(ev: CalEvent): Promise<EkEvent> {
  const m = calModule();
  if (!m) throw new Error('EventKit is unavailable');
  const cached = occurrenceCache.get(cacheKey(ev));
  if (cached && occurrenceMatches(cached, ev)) return cached;

  const id = ekIdOf(ev.href);
  let base: EkEvent | null = null;
  try {
    base = await m.ExpoCalendarEvent.get(id);
  } catch {
    base = null;
  }
  if (base && occurrenceMatches(base, ev)) return base;
  if (base) {
    try {
      const occ = base.getOccurrenceSync({
        instanceStartDate: parseAppDateTime(ev.start),
      });
      if (occurrenceMatches(occ, ev)) return occ;
    } catch {
      /* 下の走査へフォールバック */
    }
  }
  // 走査フォールバック: 対象日の前後で occurrenceDate が一致する回を探す
  const calendars = await m.getCalendars(m.EntityTypes.EVENT);
  const center = parseAppDateTime(ev.start);
  const events = await m.listEvents(
    calendars.map((c) => c.id),
    new Date(center.getTime() - 2 * 24 * 3600 * 1000),
    new Date(center.getTime() + 2 * 24 * 3600 * 1000)
  );
  const found = events.find((e) => {
    const occ = e.originalStartDate
      ? toJstIso(e.originalStartDate as string)
      : null;
    if (ev.recId) return occ === ev.recId && e.calendarId === ekIdOf(ev.calendarHref);
    return e.id === id;
  });
  if (found) return found;
  throw new Error('対象の予定が見つかりませんでした');
}

/** シリーズ全体（この回以降）を対象にする span 付きオブジェクトを得る */
async function resolveFuture(ev: CalEvent): Promise<EkEvent> {
  const occ = await resolveOccurrence(ev);
  const future = occ.getOccurrenceSync({
    instanceStartDate: parseAppDateTime(toJstIso(occ.startDate as string)),
    futureEvents: true,
  });
  if (!occurrenceMatches(future, ev)) {
    throw new Error('対象の予定が見つかりませんでした');
  }
  return future;
}

/** シリーズのマスター（先頭回）を解決する。シリーズ全削除用 */
async function resolveSeriesMaster(ev: CalEvent): Promise<EkEvent> {
  const m = calModule();
  if (!m) throw new Error('EventKit is unavailable');
  const occ = await resolveOccurrence(ev);
  if (!occ.isDetached) {
    // 通常回ならシリーズ id からマスターを引ける
    try {
      return await m.ExpoCalendarEvent.get(occ.id);
    } catch {
      return occ;
    }
  }
  // 切り離し回はシリーズ id を直接持たない。同カレンダー・同タイトルの
  // 繰り返しシリーズを前後370日で探す（EventKit のローカル検索は速い）
  const calendars = await m.getCalendars(m.EntityTypes.EVENT);
  const calId = ekIdOf(ev.calendarHref);
  const center = parseAppDateTime(ev.recId || ev.start);
  const events = await m.listEvents(
    calendars.map((c) => c.id),
    new Date(center.getTime() - 370 * 24 * 3600 * 1000),
    new Date(center.getTime() + 370 * 24 * 3600 * 1000)
  );
  const series = events.find(
    (e) =>
      !e.isDetached &&
      !!e.recurrenceRule &&
      e.calendarId === calId &&
      e.title === ev.title
  );
  if (!series) throw new Error('シリーズが見つかりませんでした');
  return m.ExpoCalendarEvent.get(series.id);
}

// ---------- 書き込み ----------

/** 純粋側のルール表現を expo-calendar の型へ寄せる */
function toNativeRule(r: EkRecurrenceRuleLike | null): RecurrenceRule | null {
  if (!r) return null;
  const out: RecurrenceRule = { frequency: r.frequency as Frequency };
  if (r.interval != null) out.interval = r.interval;
  if (r.endDate != null) out.endDate = r.endDate;
  if (r.occurrence != null) out.occurrence = r.occurrence;
  if (r.daysOfTheWeek?.length) {
    out.daysOfTheWeek = r.daysOfTheWeek.map((d) => ({
      dayOfTheWeek: d.dayOfTheWeek,
      ...(d.weekNumber != null ? { weekNumber: d.weekNumber } : {}),
    }));
  }
  if (r.daysOfTheMonth?.length) out.daysOfTheMonth = r.daysOfTheMonth;
  return out;
}

function toNativeDetails(
  d: EkEventDetails,
  includeRule: boolean
): Partial<ModifiableEventProperties> {
  const out: Partial<ModifiableEventProperties> = {
    title: d.title,
    startDate: d.startDate,
    endDate: d.endDate,
    allDay: d.allDay,
    location: d.location,
    notes: d.notes,
    url: d.url,
    alarms: d.alarms,
    timeZone: d.timeZone,
  };
  if (includeRule) out.recurrenceRule = toNativeRule(d.recurrenceRule);
  return out;
}

export async function eventKitAdd(payload: CalWritePayload): Promise<void> {
  const m = calModule();
  if (!m) throw new Error('EventKit is unavailable');
  const href = payload.calendarHref || '';
  if (!href.startsWith(EK_PREFIX)) {
    throw new Error('追加先カレンダーが特定できませんでした');
  }
  const calendar = await m.ExpoCalendar.get(ekIdOf(href));
  await calendar.createEvent(
    toNativeDetails(payloadToEkDetails(payload), true)
  );
}

export async function eventKitUpdate(
  payload: CalWritePayload,
  ev?: CalEvent
): Promise<void> {
  const m = calModule();
  if (!m) throw new Error('EventKit is unavailable');
  const scope = payload.scope || 'single';
  const target: CalEvent =
    ev ??
    ({
      href: payload.href || '',
      recId: payload.occStart || null,
      start: payload.occStart || payload.start,
      calendarHref: payload.calendarHref || '',
      title: payload.title,
      recurring: scope !== 'single',
    } as CalEvent);

  const ekDetails = payloadToEkDetails(payload);
  // 公開 update() は details 内で null のキーを「消去」として扱う。
  // ルールに触れたくない場合はキー自体を外す。
  let includeRule = true;
  if (scope === 'occurrence') {
    // この回だけの変更ではシリーズのルールに触れない
    includeRule = false;
  } else if (payload.rrule == null) {
    // 切り離し回から開いたシリーズ編集でルールが失われている場合は
    // 「繰り返しなし」への変更と区別できないため、既存ルールを保持する
    const lostRule = !!ev?.recurring && !ev?.rrule;
    if (lostRule) includeRule = false;
  }
  const details = toNativeDetails(ekDetails, includeRule);

  const obj =
    scope === 'series'
      ? await resolveFuture(target)
      : await resolveOccurrence(target);

  const wantCalId =
    payload.calendarHref && payload.calendarHref.startsWith(EK_PREFIX)
      ? ekIdOf(payload.calendarHref)
      : null;
  const calChanged = !!wantCalId && wantCalId !== obj.calendarId;

  if (calChanged && scope === 'series') {
    // ネイティブレコードは calendarId 変更を受け付ける（型には無い）。
    // 失敗したら「シリーズ削除＋再作成」へフォールバックする
    // （切り離し回は引き継がれない）。
    try {
      await obj.update(Object.assign({}, details, { calendarId: wantCalId }));
      return;
    } catch {
      const master = await resolveSeriesMaster(target);
      const first = master.getOccurrenceSync({
        instanceStartDate: parseAppDateTime(toJstIso(master.startDate as string)),
        futureEvents: true,
      });
      await first.delete();
      const calendar = await m.ExpoCalendar.get(wantCalId);
      await calendar.createEvent(details);
      return;
    }
  }
  await obj.update(details);
}

export async function eventKitDelete(
  body: { href: string; scope: string; occStart: string },
  ev?: CalEvent
): Promise<void> {
  const target: CalEvent =
    ev ??
    ({
      href: body.href,
      recId: body.scope === 'single' ? null : body.occStart,
      start: body.occStart,
      calendarHref: '',
      title: '',
      recurring: body.scope !== 'single',
    } as CalEvent);
  if (body.scope === 'series') {
    const master = await resolveSeriesMaster(target);
    const first = master.getOccurrenceSync({
      instanceStartDate: parseAppDateTime(toJstIso(master.startDate as string)),
      futureEvents: true,
    });
    await first.delete();
    return;
  }
  const occ = await resolveOccurrence(target);
  await occ.delete();
}

export async function eventKitCopy(ev: CalEvent): Promise<void> {
  const m = calModule();
  if (!m) throw new Error('EventKit is unavailable');
  const calendar = await m.ExpoCalendar.get(ekIdOf(ev.calendarHref));
  await calendar.createEvent(
    toNativeDetails(
      payloadToEkDetails({
        title: ev.title,
        allDay: ev.allDay,
        start: ev.start,
        end: ev.end,
        rrule: null,
        alarmMin: ev.alarmMin,
        location: ev.location,
        url: ev.url,
        notes: ev.notes,
      }),
      true
    )
  );
}
