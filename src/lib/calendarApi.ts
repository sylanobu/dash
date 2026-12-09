import { CalEvent } from './api';
import { getCalSource } from './calSource';
import { CalWritePayload } from './eventKitMap';
import {
  eventKitAdd,
  eventKitCopy,
  eventKitDelete,
  eventKitUpdate,
} from './eventKit';
import { QueuedReason, runMutation } from './offlineQueue';

/**
 * Phase 44: カレンダー書き込みの振り分け。
 *
 * - EventKit 経路: 端末カレンダーへ直接書く（オフラインでも書ける）。
 * - Worker 経路: オフラインキュー経由で Worker API へ送る。
 *   キューに残った場合は 'queued' を返し、呼び出し側は楽観表示を維持する。
 *
 * 戻り値: 'done' = 送信済み、'queued' = 未送信（後で自動送信）。
 * 恒久失敗は throw する。
 */

export type CalWriteOutcome =
  | { status: 'done' }
  | { status: 'queued'; queuedReason: QueuedReason };

/** キューに残ったときの表示文。オフライン表示は通信断のときだけ出す */
export function queuedFlashText(outcome: CalWriteOutcome): string {
  if (outcome.status !== 'queued') return '';
  switch (outcome.queuedReason.kind) {
    case 'network':
      return 'オフラインのため、接続が戻ったら送信します';
    case 'server':
      return `サーバーエラーのため、自動で再送します（${outcome.queuedReason.detail || 'サーバーエラー'}）`;
    case 'blocked':
      return '未送信の変更が残っています。自動で再送します';
  }
}

export interface CalWriteMeta {
  /** 対象イベント（楽観表示の台帳登録と EventKit の回解決に使う） */
  ev?: CalEvent;
  /** 楽観表示に使ったローカルイベント群（Worker 経路の台帳再登録用） */
  localEvents?: CalEvent[];
  /** 対象日（YYYY-MM-DD。送信後の整合取得に使う） */
  date?: string;
}

export async function calAdd(
  payload: CalWritePayload,
  meta: CalWriteMeta = {}
): Promise<CalWriteOutcome> {
  if (getCalSource() === 'eventkit') {
    await eventKitAdd(payload);
    return { status: 'done' };
  }
  const r = await runMutation(
    'calendarAdd',
    {
      payload: payload as unknown as Record<string, unknown>,
      localEvents: meta.localEvents ?? [],
      date: meta.date ?? (payload.start || '').slice(0, 10),
    },
    '予定の追加'
  );
  return r.status === 'done'
    ? { status: 'done' }
    : { status: 'queued', queuedReason: r.queuedReason };
}

export async function calUpdate(
  payload: CalWritePayload,
  meta: CalWriteMeta = {}
): Promise<CalWriteOutcome> {
  if (getCalSource() === 'eventkit') {
    await eventKitUpdate(payload, meta.ev);
    return { status: 'done' };
  }
  const r = await runMutation(
    'calendarUpdate',
    {
      payload: payload as unknown as Record<string, unknown>,
      ev: (meta.ev ?? null) as unknown as Record<string, unknown>,
      localEvents: meta.localEvents ?? [],
      scope: payload.scope || 'single',
      date:
        meta.date ??
        (payload.occStart || payload.start || '').slice(0, 10),
    },
    '予定の変更'
  );
  return r.status === 'done'
    ? { status: 'done' }
    : { status: 'queued', queuedReason: r.queuedReason };
}

export async function calDelete(
  body: { href: string; scope: string; occStart: string },
  meta: CalWriteMeta = {}
): Promise<CalWriteOutcome> {
  if (getCalSource() === 'eventkit') {
    await eventKitDelete(body, meta.ev);
    return { status: 'done' };
  }
  const r = await runMutation(
    'calendarDelete',
    {
      body: body as unknown as Record<string, unknown>,
      ev: (meta.ev ?? null) as unknown as Record<string, unknown>,
      scope: body.scope,
      date: meta.date ?? body.occStart.slice(0, 10),
    },
    '予定の削除'
  );
  return r.status === 'done'
    ? { status: 'done' }
    : { status: 'queued', queuedReason: r.queuedReason };
}

export async function calCopy(
  ev: CalEvent,
  meta: CalWriteMeta = {}
): Promise<CalWriteOutcome> {
  if (getCalSource() === 'eventkit') {
    await eventKitCopy(ev);
    return { status: 'done' };
  }
  const r = await runMutation(
    'calendarCopy',
    {
      href: ev.href,
      ev: ev as unknown as Record<string, unknown>,
      localEvents: meta.localEvents ?? [],
      date: meta.date ?? ev.start.slice(0, 10),
    },
    '予定の複製'
  );
  return r.status === 'done'
    ? { status: 'done' }
    : { status: 'queued', queuedReason: r.queuedReason };
}
