import { useSyncExternalStore } from 'react';
import { DashRecord } from './api';

/**
 * 計測中セッション（openRecord）の単一の情報源（Phase 7 バグ修正）。
 *
 * 以前はホームと課題タブがそれぞれ /api/data のコピーを保持していたため、
 * ホームで終了しても課題タブ側の古い openRecord が残り、「計測中です。
 * 止めてから開始してください」と誤判定して再開始がブロックされた。
 * 以後は全画面がこのストアを見て、開始/終了はここを即時に更新する。
 * /api/data の再取得が成功したら syncOpenRecord でサーバー真値に合わせる。
 */
let openRecord: DashRecord | null = null;
let synced = false;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function getOpenRecord(): DashRecord | null {
  return openRecord;
}

/** /api/data の取得結果でストアをサーバー真値に同期する */
export function syncOpenRecord(rec: DashRecord | null) {
  synced = true;
  if (openRecord !== rec) {
    openRecord = rec;
    emit();
  }
}

/** 楽観表示用: 開始/終了のローカル変更を即時に反映する */
export function setOpenRecordLocal(rec: DashRecord | null) {
  if (openRecord !== rec) {
    openRecord = rec;
    emit();
  }
}

export function useOpenRecord(): DashRecord | null {
  return useSyncExternalStore(
    subscribe,
    () => openRecord,
    () => openRecord
  );
}

/** Phase 45: ウィジェット同期などが計測中記録の変化を購読するための窓口 */
export function subscribeOpenRecord(cb: () => void): () => void {
  return subscribe(cb);
}

/** 初回同期が済んでいるか（未同期の間は画面側の data.openRecord を使う） */
export function useTimerSynced(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => synced,
    () => synced
  );
}
