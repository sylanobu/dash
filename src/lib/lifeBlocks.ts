import { CalEvent } from './api';

/**
 * 生活ブロック: 時間割の背景表示と空き時間計算のための固定枠。
 * 識別ルール（Phase 21b、ユーザー決定 2026-12-05）:
 * **「計画」カレンダーの予定は全件が生活ブロック**。タイトル判定はしない
 * （計画カレンダー自体を生活カレンダーとする運用に変わったため）。
 * Phase 7〜21 の旧ルール（カレンダー名 + タイトル 学校/部活/睡眠/移動 の
 * 完全一致）は廃止。シート書き出し（Phase 21、Worker 側 SHEET_BG_CALENDAR）
 * と定義を統一してある — 片方だけ戻さないこと。
 */
export const LIFE_BLOCK_CALENDAR = '計画';

export function isLifeBlock(ev: CalEvent): boolean {
  return ev.calendar === LIFE_BLOCK_CALENDAR;
}

/** フォーム値（"YYYY-MM-DD" / "YYYY-MM-DDTHH:MM"）を API 形式の ISO にそろえる */
export function toIsoLocal(s: string): string {
  if (s.length === 10) return `${s}T00:00:00+09:00`;
  if (s.length === 16) return `${s}:00+09:00`;
  return s;
}

let tempSeq = 0;
/** 楽観表示用の一時イベント href（サーバー再取得で実イベントに置き換わる） */
export function tempHref(): string {
  tempSeq += 1;
  return `temp-${Date.now()}-${tempSeq}`;
}

export function isTempHref(href: string): boolean {
  return href.startsWith('temp-');
}

/**
 * 再取得結果に、まだサーバーへ反映されていない楽観表示用の一時イベントを
 * 残す（タイトル+開始+終了が一致する実イベントが来たらそちらに置き換わる）。
 * iCloud 側の反映遅延で「保存した予定が一瞬消える」のを防ぐため。
 */
export function mergeTempEvents(
  prev: CalEvent[] | undefined,
  next: CalEvent[]
): CalEvent[] {
  if (!prev) return next;
  const key = (e: CalEvent) =>
    `${e.title}|${e.start.slice(0, 16)}|${e.end.slice(0, 16)}`;
  const keys = new Set(next.map(key));
  const extra = prev.filter((e) => isTempHref(e.href) && !keys.has(key(e)));
  return extra.length ? [...next, ...extra] : next;
}
