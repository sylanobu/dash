/**
 * Phase 46: BG 定期チェックの差分検知（純粋ロジック）。
 *
 * ネイティブ側（DashBackgroundCheck.swift）と同じ規則を TS に写したもの。
 * BG 実行は JS を起動せず Swift 側で完結するが、規則の検証はこの
 * ミラーに対する単体テスト（verify/test46.mjs）で行う。
 *
 * 規則:
 * - 初回（前回ダイジェストなし）は基準保存のみで通知しない。
 * - 日付が替わった場合はタスク・予定の差分を基準化する
 *   （毎朝「今日のタスクが追加されました」が大量に出るのを防ぐ。
 *   明日期限は締切リマインダーが前日7:00に担う）。
 *   お知らせ（notice）は日付をまたいでも未読分を通知する。
 * - お知らせ: 未読 id ごとに1件。
 * - 明日期限: due が明日になり、かつ未完了のタスク。
 *   （新規出現、または due が明日に変わったもの）
 * - タスク追加: 前回に無い未完了タスク（明日期限のものを除く）。
 * - 予定: 前回に無い、または開始時刻が変わった予定
 *   （終了済みの時刻つき予定は除く）。
 * - 同種の変更が3件以上なら1件にまとめる。
 */

export interface BgNotice {
  id: string;
  title: string;
  body: string;
}

export interface BgTask {
  id: string;
  title: string;
  done: boolean;
  due: string | null;
}

export interface BgEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendarName: string;
}

export interface BgDigest {
  date: string;
  notices: BgNotice[];
  todayTasks: BgTask[];
  todayEvents: BgEvent[];
}

export type BgNotificationKind =
  | 'notice'
  | 'taskAdded'
  | 'dueTomorrow'
  | 'eventChanged';

export interface BgNotification {
  kind: BgNotificationKind;
  title: string;
  body: string;
  dedupeKey: string;
}

function addDaysYmd(ymd: string, days: number): string {
  const ms = Date.parse(`${ymd}T00:00:00Z`) + days * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

function hhmm(iso: string): string {
  return iso.length >= 16 ? iso.slice(11, 16) : '';
}

function groupedBody(titles: string[]): string {
  const shown = titles.slice(0, 3).join('、');
  return titles.length > 3 ? `${shown}、ほか${titles.length - 3}件` : shown;
}

export function bgDiffNotifications(
  last: BgDigest | null,
  digest: BgDigest,
  nowMs: number
): BgNotification[] {
  if (!last) return [];
  const out: BgNotification[] = [];

  const seenNotices = new Set(last.notices.map((n) => n.id));
  for (const n of digest.notices) {
    if (!seenNotices.has(n.id)) {
      out.push({
        kind: 'notice',
        title: n.title,
        body: n.body,
        dedupeKey: `notice:${n.id}`,
      });
    }
  }

  // 日付が替わったらタスク・予定は基準化する（お知らせのみ通知）
  if (last.date !== digest.date) return out;

  const tomorrow = addDaysYmd(digest.date, 1);
  const lastTasks = new Map(last.todayTasks.map((t) => [t.id, t]));
  const dueTomorrow: BgTask[] = [];
  const added: BgTask[] = [];
  for (const t of digest.todayTasks) {
    if (t.done) continue;
    const prev = lastTasks.get(t.id);
    const isDueTomorrow =
      t.due === tomorrow && (!prev || prev.due !== tomorrow);
    if (isDueTomorrow) dueTomorrow.push(t);
    else if (!prev) added.push(t);
  }
  if (dueTomorrow.length > 2) {
    out.push({
      kind: 'dueTomorrow',
      title: '明日期限の課題があります',
      body: groupedBody(dueTomorrow.map((t) => t.title)),
      dedupeKey: `dueTomorrow:${digest.date}:group`,
    });
  } else {
    for (const t of dueTomorrow) {
      out.push({
        kind: 'dueTomorrow',
        title: '明日期限の課題があります',
        body: t.title,
        dedupeKey: `dueTomorrow:${t.id}`,
      });
    }
  }
  if (added.length > 2) {
    out.push({
      kind: 'taskAdded',
      title: '今日のタスクが追加されました',
      body: groupedBody(added.map((t) => t.title)),
      dedupeKey: `taskAdded:${digest.date}:group`,
    });
  } else {
    for (const t of added) {
      out.push({
        kind: 'taskAdded',
        title: '今日のタスクが追加されました',
        body: t.title,
        dedupeKey: `taskAdded:${t.id}`,
      });
    }
  }

  const lastEvents = new Map(last.todayEvents.map((e) => [e.id, e]));
  const changed: BgEvent[] = [];
  for (const ev of digest.todayEvents) {
    if (!ev.allDay) {
      const endMs = Date.parse(ev.end);
      if (!Number.isNaN(endMs) && endMs <= nowMs) continue;
    }
    const prev = lastEvents.get(ev.id);
    if (!prev || prev.start !== ev.start) changed.push(ev);
  }
  const eventBody = (ev: BgEvent) =>
    ev.allDay ? `${ev.title}（終日）` : `${ev.title} ${hhmm(ev.start)}`;
  if (changed.length > 2) {
    out.push({
      kind: 'eventChanged',
      title: '予定が追加/変更されました',
      body: groupedBody(changed.map(eventBody)),
      dedupeKey: `eventChanged:${digest.date}:group`,
    });
  } else {
    for (const ev of changed) {
      out.push({
        kind: 'eventChanged',
        title: '予定が追加/変更されました',
        body: eventBody(ev),
        dedupeKey: `eventChanged:${ev.id}`,
      });
    }
  }
  return out;
}
