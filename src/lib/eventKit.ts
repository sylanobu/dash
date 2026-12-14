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
  ekEventsToCalResponsePaired,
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

/**
 * フルアクセスかどうかを実地に確かめる。
 * iOS 17+ の「追加のみ（writeOnly）」許可でも granted は true になるが、
 * expo-calendar の読み取り・更新はフルアクセス必須で例外になる。
 * granted だけ見て連携オンにすると「表示はキャッシュ、保存は全部失敗」
 * になるため、空の listEvents でガードを通るか確認する。
 */
async function probeFullAccess(m: CalendarModule): Promise<boolean> {
  try {
    const now = new Date();
    await m.listEvents([], now, now);
    return true;
  } catch {
    return false;
  }
}

export async function getEventKitPermission(): Promise<EventKitPermission> {
  const m = calModule();
  if (!m) return 'unavailable';
  try {
    const r = await m.getCalendarPermissions();
    if (r.granted) {
      return (await probeFullAccess(m)) ? 'granted' : 'writeOnly';
    }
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
    if (r.granted) {
      return (await probeFullAccess(m)) ? 'granted' : 'writeOnly';
    }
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
  const { resp, pairs } = ekEventsToCalResponsePaired(calendars, events);
  // 取得範囲のオブジェクトを差し替える（範囲外の古い参照は残す）
  const freshKeys = new Set<string>();
  pairs.forEach(({ mapped, raw }) => {
    const key = cacheKey(mapped);
    freshKeys.add(key);
    occurrenceCache.set(key, raw as EkEvent);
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

/** 日時文字列同士を「瞬間」として比べる（表記ゆれ・秒以下の差を吸収） */
function sameInstant(a: string | Date | null | undefined, b: string): boolean {
  if (a == null) return false;
  const am = a instanceof Date ? a.getTime() : parseAppDateTime(a).getTime();
  const bm = parseAppDateTime(b).getTime();
  return Number.isFinite(am) && Number.isFinite(bm) && am === bm;
}

function occurrenceMatches(obj: EkEvent, ev: CalEvent): boolean {
  if (ev.recId) {
    // 元の回開始が一致すれば正。切り離し回など originalStartDate が
    // 取れない/ずれる場合は、現在の開始が一致すれば同じ回とみなす
    // （同一シリーズで開始が重なる回は存在しないため安全）。
    return (
      sameInstant(obj.originalStartDate as string | undefined, ev.recId) ||
      sameInstant(obj.startDate as string, ev.start)
    );
  }
  return sameInstant(obj.startDate as string, ev.start);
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
    // ネイティブの getOccurrence は開始時刻一致で回を探す。移動済みの回は
    // 現在の開始（ev.start）、通常回は元の回開始（recId）でも一致する。
    // 両方試して、一致したものだけ採用する。
    const candidates = [ev.start, ev.recId].filter(
      (v, i, a): v is string => !!v && a.indexOf(v) === i
    );
    for (const cand of candidates) {
      try {
        const occ = base.getOccurrenceSync({
          instanceStartDate: parseAppDateTime(cand),
        });
        if (occurrenceMatches(occ, ev)) return occ;
      } catch {
        /* 次の候補へ */
      }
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
    if (e.id !== id) return false;
    if (!ev.recId) return true;
    // カレンダーは移動直後など食い違いうるので条件に入れない
    return (
      sameInstant(e.originalStartDate as string | undefined, ev.recId) ||
      sameInstant(e.startDate as string, ev.start)
    );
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
  const candidates = events.filter(
    (e) =>
      !e.isDetached &&
      !!e.recurrenceRule &&
      e.calendarId === calId &&
      e.title === ev.title
  );
  const seriesIds = [...new Set(candidates.map((e) => e.id))];
  if (!seriesIds.length) throw new Error('シリーズが見つかりませんでした');
  if (seriesIds.length > 1) {
    // 同名シリーズが複数あると特定できない。別シリーズを消すより止める
    throw new Error('同名の繰り返し予定が複数あり、対象を特定できませんでした');
  }
  return m.ExpoCalendarEvent.get(seriesIds[0]);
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
      await verifyUpdated(target, payload, wantCalId);
      return;
    } catch {
      // 先に新カレンダーへ作成してから旧シリーズを消す。
      // 逆順だと再作成失敗でシリーズ自体が失われる
      const calendar = await m.ExpoCalendar.get(wantCalId);
      await calendar.createEvent(details);
      const master = await resolveSeriesMaster(target);
      const first = master.getOccurrenceSync({
        instanceStartDate: parseAppDateTime(toJstIso(master.startDate as string)),
        futureEvents: true,
      });
      await first.delete();
      return;
    }
  }
  // 単発（scope single）のカレンダー移動も calendarId を渡す。
  // 以前は series のときだけ渡していたため、単発の種類変更が
  // 無言で効かなかった（保存成功扱いでカレンダーだけ戻る）。
  await obj.update(
    calChanged
      ? Object.assign({}, details, { calendarId: wantCalId })
      : details
  );
  await verifyUpdated(target, payload, calChanged ? wantCalId : null);
}

/**
 * 保存後の読み戻し検証。
 *
 * 旧実装はタイトル・開始・終了・カレンダー・recId の完全一致を要求して
 * いたが、シリーズ時刻変更では回開始（occurrenceDate）自体がずれる、
 * 切り離し回では originalStartDate の扱いが変わる等、EventKit の
 * 正規化で一致しないケースがあり、保存が成功していても失敗扱いに
 * なってロールバックされていた（連携オンで全変更が失敗する原因）。
 *
 * 新方針: update() が例外なく終われば原則成功。読み戻しで
 * 「対象回が旧値のまま残っている」ことが確認できた場合だけ本当の
 * 失敗として throw する。見つからない場合は成功として扱い、
 * 呼び出し側の再取得で画面を整合させる。
 */
async function verifyUpdated(
  target: CalEvent,
  payload: CalWritePayload,
  wantCalId: string | null
): Promise<void> {
  const m = calModule();
  if (!m) return;
  const targetId = ekIdOf(target.href);
  const wantStartMs = parseAppDateTime(payload.start).getTime();
  const wantEndMs = parseAppDateTime(payload.end).getTime();
  const oldStartMs = parseAppDateTime(target.start).getTime();
  const minuteEq = (a: number, b: number) =>
    Math.floor(a / 60000) === Math.floor(b / 60000);

  const scan = async (): Promise<EkEvent[]> => {
    const calendars = await m.getCalendars(m.EntityTypes.EVENT);
    const centers = [wantStartMs, oldStartMs];
    const from = new Date(Math.min(...centers) - 2 * 24 * 3600 * 1000);
    const to = new Date(Math.max(...centers) + 2 * 24 * 3600 * 1000);
    return m.listEvents(
      calendars.map((c) => c.id),
      from,
      to
    ) as Promise<EkEvent[]>;
  };

  const judge = (
    events: EkEvent[]
  ): { ok?: EkEvent; stale?: EkEvent } => {
    // 成功候補: 同一シリーズ（または切り離しで id が変わった回）で
    // 新しい開始・タイトル・カレンダーが揃っているもの
    const ok = events.find((e) => {
      const startMs = parseAppDateTime(e.startDate as string).getTime();
      if (!minuteEq(startMs, wantStartMs)) return false;
      if (e.title !== payload.title) return false;
      if (wantCalId && e.calendarId !== wantCalId) return false;
      if (e.id === targetId) return true;
      // 切り離し回は id が変わる。元の回開始が一致すれば同一回
      if (
        target.recId &&
        sameInstant(e.originalStartDate as string | undefined, target.recId)
      ) {
        return true;
      }
      // シリーズ分割（futureEvents）では新しいシリーズに新しい id が
      // 付く。開始・終了・タイトルが揃った繰り返し予定は成功とみなす
      if (payload.scope === 'series' && e.recurrenceRule) {
        const endMs = parseAppDateTime(e.endDate as string).getTime();
        return minuteEq(endMs, wantEndMs);
      }
      return false;
    });
    if (ok) return { ok };
    // 旧値のまま残っている対象回（本当に効いていない証拠）
    const stale = events.find((e) => {
      if (e.id !== targetId) return false;
      const isTargetOcc = target.recId
        ? sameInstant(e.originalStartDate as string | undefined, target.recId) ||
          sameInstant(e.startDate as string, target.start)
        : true;
      if (!isTargetOcc) return false;
      const startMs = parseAppDateTime(e.startDate as string).getTime();
      const endMs = parseAppDateTime(e.endDate as string).getTime();
      const unchangedTime =
        minuteEq(startMs, oldStartMs) && !minuteEq(startMs, wantStartMs);
      const unchangedTitle =
        e.title === target.title && e.title !== payload.title;
      const unchangedEnd =
        !minuteEq(endMs, wantEndMs) && minuteEq(startMs, wantStartMs);
      const unchangedCal = !!wantCalId && e.calendarId !== wantCalId;
      return unchangedTime || unchangedTitle || unchangedEnd || unchangedCal;
    });
    return { stale };
  };

  let result = judge(await scan());
  if (!result.ok && result.stale) {
    // iCloud 同期の遅れで一瞬古く見えることがあるため、一度だけ待って再確認
    await new Promise((r) => setTimeout(r, 500));
    result = judge(await scan());
  }
  if (result.ok) {
    const found = result.ok;
    const occKey = found.originalStartDate
      ? toJstIso(found.originalStartDate as string)
      : null;
    const key =
      target.recId || occKey
        ? `${EK_PREFIX}${found.id}|${occKey || target.recId}`
        : `${EK_PREFIX}${found.id}`;
    occurrenceCache.set(key, found);
    return;
  }
  if (result.stale) {
    throw new Error('保存が反映されませんでした');
  }
  // 対象が走査範囲に見つからない（遠くへ移動した等）: 保存自体は
  // 成功しているため、再取得に委ねる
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
