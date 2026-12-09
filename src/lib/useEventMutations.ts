import { useCallback, useEffect, useRef } from 'react';
import { CalEvent, CalResponse } from './api';
import { registerCalPending, unregisterCalPending } from './calStore';
import { CalWriteOutcome, calAdd, calCopy, calDelete, calUpdate } from './calendarApi';
import { CalWritePayload } from './eventKitMap';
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
        return events.map((e) => {
          if (e.href !== req.ev!.href) return e;
          if (sameOccurrence(e, req.ev!)) return local;
          // 他の回は時刻を保ったまま共通フィールドだけ合わせる
          return {
            ...e,
            title: local.title,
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
      let outcome: CalWriteOutcome = 'done';
      for (const p of req.payloads || []) {
        const r = await calAdd(p as CalWritePayload, {
          localEvents: req.local,
        });
        if (r === 'queued') outcome = 'queued';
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
          if (outcome === 'queued') {
            // Phase 44: オフラインで未送信。楽観表示と台帳は維持し、
            // キューの送信時に台帳が再登録されて整合取得される
            flash('オフラインのため、接続が戻ったら送信します');
            return;
          }
          hapticSuccess(); // Phase 10: 保存成功の触覚
          // サーバー（iCloud）反映を待って裏で整合させる
          setTimeout(load, 1200);
          setTimeout(load, 4000);
          setTimeout(load, 10000);
        } catch (e) {
          unregisterCalPending(pendingId);
          if (snapshot) setCal(snapshot);
          // 失敗理由（Worker のエラー文・HTTP ステータス・EventKit の
          // 例外文）をそのまま出す。切り分けが速くなる
          const reason =
            e instanceof Error && e.message
              ? `（${e.message.slice(0, 80)}）`
              : '';
          flash(`保存に失敗しました${reason}`);
        }
      })();
    },
    [setCal, load, flash]
  );

  return { handleSaveRequest };
}
