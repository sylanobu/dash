import type { CalEvent, CalResponse } from './api';
import type { CalWritePayload, EventKitPermission } from './eventKitMap';

/**
 * Phase 44: Web では EventKit は使えない（Worker CalDAV 経路のみ）。
 * eventKit.ts と同じ形のスタブで、呼び出し側は permission='unavailable'
 * としてフォールバックする。
 */

export type { EventKitPermission };

export async function getEventKitPermission(): Promise<EventKitPermission> {
  return 'unavailable';
}

export async function requestEventKitPermission(): Promise<EventKitPermission> {
  return 'unavailable';
}

export async function fetchEventKitCalendar(
  _from: string,
  _to: string
): Promise<CalResponse> {
  throw new Error('EventKit is unavailable on web');
}

export async function eventKitAdd(_payload: CalWritePayload): Promise<void> {
  throw new Error('EventKit is unavailable on web');
}

export async function eventKitUpdate(
  _payload: CalWritePayload,
  _ev?: CalEvent
): Promise<void> {
  throw new Error('EventKit is unavailable on web');
}

export async function eventKitDelete(
  _body: { href: string; scope: string; occStart: string },
  _ev?: CalEvent
): Promise<void> {
  throw new Error('EventKit is unavailable on web');
}

export async function eventKitCopy(_ev: CalEvent): Promise<void> {
  throw new Error('EventKit is unavailable on web');
}
