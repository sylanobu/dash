import { useCallback, useEffect, useRef } from 'react';
import { CalEvent, CalResponse } from './api';
import { registerCalPending, unregisterCalPending } from './calStore';
import {
  CalWriteOutcome,
  calAdd,
  calCopy,
  calDelete,
  calUpdate,
  queuedFlashText,
} from './calendarApi';
import { errorReason } from './errors';
import { CalWritePayload, toJstIso } from './eventKitMap';
import { hapticSuccess } from './haptics';

/**
 * 予定の保存リクエスト（Phase 7: 描画優先 / 楽観表示）。
 * フォーム側は検証とペイロード・楽観イベントの構築だけを行い、実際の
 * API 呼び出しはこのフックが裏で実行する。画面は即座に閉じて反映され、
 * 失敗時はスナップショットへロールバック + トーストで知らせる。
 */
export interface EventSaveRequest {
  kind: 'add' | 'edit' | 'delete' | 'copy';
  /** add は複数日分を配列で渡す */
  payloads?: unknown[];
  /** 楽観表示用イベント（add/edit/copy） */
  local?: CalEvent[];
  /** 編集・削除・コピーの対象 */
  ev?: CalEvent;
  scope?: 'single' | 'occurrence' | 'series';
  /** 成功時に即時表示するトースト文 */
  msg: string;
}

function sameOccurrence(a: CalEvent, b: CalEvent): boolean {
  return a.href === b.href && (a.recId || a.start) === (b.recId || b.start);
}

export function applyLocal(
  events: CalEvent[],
  req: EventSaveRequest
): CalEvent[] {
  switch (req.kind) {
    case 'add':
      return req.local ? [...events, ...req.local] : events;
    case 'copy': {
      if (!req.ev || !req.local?.length) return events;
      const i = events.findIndex((e) => sameOccurrence(e, req.ev!));
      if (i < 0) return [...events, ...req.local];
      const out = [...events];
      out.splice(i + 1, 0, req.local[0]);
      return out;
    }
    case 'delete': {
      if (!req.ev) return events;
      if (req.scope === 'series') {
        return events.filter((e) => e.href !== req.ev!.href);
      }
      return events.filter((e) => !sameOccurrence(e, req.ev!));
    }
    case 'edit': {
      if (!req.ev || !req.local?.length) return events;
      const local = req.local[0];
      if (req.scope === 'series') {
        // シリーズ時刻変更は他の回も同じ差分だけずれる。即時描画で
        // 他の回が旧時刻のまま残らないよう、差分を適用する
        const shiftMs =
          Date.parse(local.start) - Date.parse(req.ev!.start);
        const shiftEndMs = Date.parse(local.end) - Date.parse(req.ev!.end);
        const shiftIso = (iso: string, ms: number) =>
          ms === 0 || !Number.isFinite(ms)
            ? iso
            : toJstIso(new Date(Date.parse(iso) + ms));
        return events.map((e) => {
          if (e.href !== req.ev!.href) return e;
          if (sameOccurrence(e, req.ev!)) return local;
          return {
            ...e,
            title: local.title,
            start: shiftIso(e.start, shiftMs),
            end: shiftIso(e.end, shiftEndMs),
            allDay: local.allDay,
            calendar: local.calendar,
            calendarHref: local.calendarHref,
            color: local.color,
            location: local.location,
            url: local.url,
            notes: local.notes,
            alarmMin: local.alarmMin,
            rrule: local.rrule,
          };
        });
      }
      return events.map((e) => (sameOccurrence(e, req.ev!) ? local : e));
    }
  }
}

async function runRequest(req: EventSaveRequest): Promise<CalWriteOutcome> {
  switch (req.kind) {
    case 'add': {
      let outcome: CalWriteOutcome = { status: 'done' };
      for (const p of req.payloads || []) {
        const r = await calAdd(p as CalWritePayload, {
          localEvents: req.local,
        });
        if (r.status === 'queued') outcome = r;
      }
      return outcome;
    }
    case 'edit':
      return calUpdate((req.payloads || [])[0] as CalWritePayload, {
        ev: req.ev,
        localEvents: req.local,
      });
    case 'delete':
      return calDelete(
        {
          href: req.ev!.href,
          scope: req.scope || 'single',
          occStart: req.ev!.recId || req.ev!.start,
        },
        { ev: req.ev }
      );
    case 'copy':
      return calCopy(req.ev!, { localEvents: req.local });
  }
}

/**
 * カレンダー画面・時間割の両方から使う楽観ミューテーション。
 * load は再取得関数（一時イベントのマージは呼び出し側の load 内で行う）。
 */
export function useEventMutations({
  cal,
  setCal,
  load,
  flash,
}: {
  cal: CalResponse | null;
  setCal: React.Dispatch<React.SetStateAction<CalResponse | null>>;
  load: () => void;
  flash: (msg: string) => void;
}) {
  const calRef = useRef(cal);
  useEffect(() => {
    calRef.current = cal;
  }, [cal]);

  const handleSaveRequest = useCallback(
    (req: EventSaveRequest) => {
      const snapshot = calRef.current;
      let next: CalResponse | null = null;
      if (snapshot) {
        next = { ...snapshot, events: applyLocal(snapshot.events, req) };
        setCal(next);
      }
      // Phase 12: 未確定ミューテーションとして台帳に登録し、保存後の
      // 整合取得がサーバー未反映の古い内容を返しても巻き戻らないように
      // する（calStore.mergeRange が台帳を照合する）。
      const pendingId = registerCalPending(req, next?.events);
      flash(req.msg);
      (async () => {
        try {
          const outcome = await runRequest(req);
          if (outcome.status === 'queued') {
            // Phase 44: 未送信。楽観表示と台帳は維持し、キューの
            // 送信時に台帳が再登録されて整合取得される。表示文は
            // 理由（通信断 / サーバーエラー / 先行待ち）で出し分ける
            flash(queuedFlashText(outcome));
            return;
          }
          hapticSuccess(); // Phase 10: 保存成功の触覚
          // 保存直後に即時整合し、その後も iCloud 反映の遅れに備えて
          // 裏で取り直す（台帳が古い応答への巻き戻りを防ぐ）
          load();
          setTimeout(load, 1200);
          setTimeout(load, 4000);
          setTimeout(load, 10000);
        } catch (e) {
          unregisterCalPending(pendingId);
          if (snapshot) setCal(snapshot);
          // 失敗理由（Worker のエラー文・HTTP ステータス・EventKit の
          // 例外文）をそのまま出す。切り分けが速くなる
          flash(`保存に失敗しました${errorReason(e)}`);
        }
      })();
    },
    [setCal, load, flash]
  );

  return { handleSaveRequest };
}
