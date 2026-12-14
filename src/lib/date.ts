// 日付ヘルパー（すべて JST 前提。Worker が返す ISO は +09:00 付き）
export const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

export function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 学習日の切り替え時刻（午前3時。ユーザー指示 2026-12-13）。
 * 深夜0〜3時は前日として扱う。記録・統計だけでなく、タスクの「今日」
 * （ホーム・課題・ウィジェット・バッジ・締切判定）とヘッダーの日付表示も
 * 同じ基準。暦日のままなのはカレンダー予定と試験カウントダウンだけ。 */
export const RECORD_DAY_CUTOFF_HOUR = 3;

/** epoch ms → 記録日（午前3時切り替えの YYYY-MM-DD） */
export function recordDayOfMs(ms: number): string {
  const d = new Date(ms + (9 - RECORD_DAY_CUTOFF_HOUR) * 3600 * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** ISO 文字列 → 記録日。解釈できなければ '' */
export function recordDayOfIso(iso: string | null | undefined): string {
  const ms = Date.parse(iso || '');
  return Number.isFinite(ms) ? recordDayOfMs(ms) : '';
}

/** 現在の記録日（午前3時切り替え） */
export function recordTodayJst(): string {
  return recordDayOfMs(Date.now());
}

/** タスクの「今日」（午前3時切り替え。記録日と同一基準） */
export function taskTodayJst(): string {
  return recordDayOfMs(Date.now());
}

export function todayJst(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** 現在時刻を JST の ISO 文字列（+09:00 付き）で返す。楽観表示用の一時記録などに使う */
export function nowIsoJst(): string {
  return isoJstFromEpochMs(Date.now());
}

/** epoch ms を JST の ISO 文字列（+09:00 付き）へ変換する（Phase 46: ウィジェット操作の実時刻復元用） */
export function isoJstFromEpochMs(ms: number): string {
  const d = new Date(ms + 9 * 3600 * 1000);
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+09:00`
  );
}

export function nowMinutesJst(): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return h * 60 + m;
}

/** "YYYY-MM-DD" をローカル日付として解釈して曜日などを取る */
export function parseYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(ymd: string, n: number): string {
  const d = parseYmd(ymd);
  d.setDate(d.getDate() + n);
  return toYmd(d);
}

export function mondayOf(ymd: string): string {
  const dow = parseYmd(ymd).getDay();
  return addDays(ymd, -((dow + 6) % 7));
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 86400000);
}

/** "M月D日（曜）" */
export function fmtDateJa(ymd: string): string {
  const d = parseYmd(ymd);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`;
}

/** ISO の時刻部分 "HH:MM" */
export function fmtTime(iso: string | null | undefined): string {
  return iso ? iso.slice(11, 16) : '';
}

/** ISO の時刻を 0:00 からの分に */
export function minutesOf(iso: string): number {
  return Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
}

/** 分 → "1時間20分" / "45分" */
export function fmtDurMin(min: number | null | undefined): string {
  if (min == null || isNaN(min)) return '';
  const m = Math.round(min);
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return `${h}時間${r ? `${r}分` : ''}`;
}

/** 経過秒 → "1:23:45" / "5:23"（Web 版 Elapsed と同じ: 時間なしは分を詰めない） */
export function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

/** "M月D日"（Web 版 fmtDate と同じ） */
export function fmtDateMd(ymd: string | null | undefined): string {
  if (!ymd) return '';
  const d = parseYmd(ymd.slice(0, 10));
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** "YYYY-MM-DD" + 分 → "YYYY-MM-DDTHH:MM" */
export function isoFromMinutes(ymd: string, min: number): string {
  return `${ymd}T${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
}

/**
 * "YYYY-MM-DD" + 分（0〜1440 に収まらない値も可）→ 日を跨いで繰り上げ/繰り下げした
 * "YYYY-MM-DDTHH:MM"。日跨ぎ予定（23:00〜翌1:00 等）のドラッグ確定用。
 * isoFromMinutes は 1440 以上で "T25:00" のような不正な文字列を作るため、
 * 実時間を保持する経路ではこちらを使う。
 */
export function isoFromMinutesAbs(ymd: string, min: number): string {
  const days = Math.floor(min / 1440);
  const rest = min - days * 1440;
  const d = days === 0 ? ymd : addDays(ymd, days);
  return `${d}T${pad(Math.floor(rest / 60))}:${pad(rest % 60)}`;
}
