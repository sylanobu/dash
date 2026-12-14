import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import { ApiError, CalEvent, CalResponse } from './api';
import { fetchCalendarRouted, getCalSource, initCalSource } from './calSource';
import { addDays, mondayOf, todayJst } from './date';
import { isTempHref } from './lifeBlocks';

/**
 * Phase 11: カレンダーデータの共有ストア + 永続キャッシュ。
 *
 * 背景（実機報告）:
 * - 時間割/カレンダーは開くたびにネットワーク待ちで、即時描画されなかった。
 * - 今週以外の週は、取得済み範囲の外に出ると何も描かれなかった。従来の
 *   各画面は「表示週の7日間」しか取得せず、週を切り替えると前週の予定が
 *   新しい週の日付でフィルタされて空になり、未キャッシュのサーバー窓
 *   （iCloud 全件取得で数秒）の応答を待つ間は無表示・無スピナー・
 *   エラーも出ない（cal があるとエラー表示分岐に入らない）状態だった。
 *
 * 方式（Web 版 Dash の IndexedDB + 週キャッシュと同じ stale-while-revalidate）:
 * - 取得済みの予定は全週ぶんをメモリに保持し、AsyncStorage にも永続化する。
 *   起動時は hydrateCalCache() で即座に描ける状態にしてから裏で更新する。
 * - ensureCalWeek(monday): 未取得の週は前後1週を含めた3週間を1リクエストで
 *   取得する（サーバーは9週間窓をキャッシュしているのでコストは同じ）。
 *   ディスクから復元した週は「stale」として、表示は即座にしつつ裏で
 *   その週だけ再取得する。
 * - refreshCalWeek(monday): 編集後の整合用に、その週だけを強制再取得する。
 * - 取得範囲と重なる既存予定は新しい結果で置き換える（削除も反映される）。
 *   楽観表示中の一時イベント（temp href）は範囲外と同じく保持し、
 *   実イベントが届いたら置き換える。
 */

const CACHE_KEY = 'dash_cal_cache_v1';

export interface CalState {
  /** 取得済み全週ぶんの予定 + カレンダー一覧。未取得/未復元なら null */
  data: CalResponse | null;
  /** 取得が完了した週（月曜 YYYY-MM-DD）の集合 */
  loadedWeeks: string[];
  /** 初回取得に失敗したときのエラー文（data がある場合は使わない） */
  err: string;
}

let state: CalState = { data: null, loadedWeeks: [], err: '' };
const listeners = new Set<() => void>();

function emit(next: CalState) {
  state = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useCalStore(): CalState {
  return useSyncExternalStore(subscribe, () => state);
}

/** Phase 46: ウィジェット同期がカレンダー変化を購読するための窓口 */
export function subscribeCalData(cb: () => void): () => void {
  return subscribe(cb);
}

export function getCalData(): CalResponse | null {
  return state.data;
}

/** 401 のときに呼ぶハンドラ（AuthProvider が signOut を登録する） */
let unauthorizedHandler: (() => void) | null = null;
export function setCalUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

// ---------- 永続キャッシュ ----------

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function persistNow(): Promise<void> {
  if (!state.data) return Promise.resolve();
  return AsyncStorage.setItem(
    CACHE_KEY,
    JSON.stringify({
      v: 1,
      // Phase 44: 取得元（worker / eventkit）。起動時に現在の取得元と
      // 食い違えば破棄して取り直す（別経路の href が混ざらないように）
      source: getCalSource(),
      events: state.data.events,
      calendars: state.data.calendars,
      weeks: state.loadedWeeks,
      at: Date.now(),
    })
  ).catch(() => {
    /* 保存できなくても表示は続ける */
  });
}
function persist() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    void persistNow();
  }, 400);
}

let hydrated = false;
/** 復元したキャッシュの取得元（Phase 44。旧キャッシュは worker 扱い） */
let hydratedSource: string | null = null;
/** ディスク上の前回キャッシュを読み込む（起動時に1回。速い描画のため） */
export async function hydrateCalCache(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    if (!p || !Array.isArray(p.events)) return;
    hydratedSource = typeof p.source === 'string' ? p.source : 'worker';
    // 復元した週は stale（裏で再取得するまで最新とは限らない）
    for (const w of p.weeks || []) staleWeeks.add(w);
    if (!state.data) {
      emit({
        data: { events: p.events, calendars: p.calendars || [] },
        loadedWeeks: p.weeks || [],
        err: '',
      });
    } else {
      // ネットワーク取得の方が先に終わっていた場合は、復元ぶんの週だけ広げる
      const weeks = Array.from(
        new Set([...state.loadedWeeks, ...(p.weeks || [])])
      );
      const have = new Set(
        state.data.events.map((e) => `${e.href}|${e.recId || e.start}`)
      );
      const extra = (p.events as CalEvent[]).filter(
        (e) => !have.has(`${e.href}|${e.recId || e.start}`)
      );
      emit({
        ...state,
        data: { ...state.data, events: [...state.data.events, ...extra] },
        loadedWeeks: weeks,
      });
    }
  } catch {
    /* 読めなければ無視（通常の取得で賄う） */
  }
}

// ---------- 楽観ミューテーションの保護（Phase 12） ----------

/**
 * 背景（実機報告の訂正）: 「時間割の即時描画ができてない」は初回表示では
 * なく「保存したあと」の話だった。監査結果:
 * - 追加/コピー: 一時 href の楽観イベントは mergeRange が保持するので
 *   即時反映され、サーバー反映まで安定していた（正常）。
 * - 編集/削除: 楽観書き込み自体は保存と同フレームでストアに入るが、
 *   保存後の整合取得（1.2s/4s/10s の refreshCalWeek）が mergeRange で
 *   「取得範囲と重なる非一時イベントをサーバー結果で総入れ替え」する
 *   ため、iCloud 反映前の古い内容が戻ると時間割が保存前の状態へ
 *   スナップバックし、削除した予定は復活していた。保存前に飛んでいた
 *   取得の応答でも同じ逆戻りが起きる。
 * - ドラッグ/リサイズ: overrides がグリッド表示だけは守っていたが、
 *   ストア本体は同じ理由で巻き戻り、週移動で overrides が消えると
 *   サーバー未反映の間は元の位置へ戻っていた。
 *
 * 対策: 未確定ミューテーションの台帳（pending）をストアに持ち、
 * mergeRange がマージのたびに照合する。
 * - upsert（追加/編集/コピーの楽観イベント）: サーバー結果に同一
 *   identity + 同内容が現れるまで「未確定」として保持し、マージ結果へ
 *   常に楽観側を優先適用する。現れた時点で確定として台帳から外す。
 * - delete: tombstone として保持し、サーバー結果に残っている間は
 *   落とし続ける。取得範囲が削除日を含み、かつ結果に無ければ確定。
 * - 台帳は 120 秒で失効（サーバー正規化などで永遠に一致しない場合の
 *   保険）。保存リクエスト自体の失敗時は呼び出し側が unregister して
 *   従来どおりスナップショットへロールバックする。
 */

export function calIdentityKey(e: CalEvent): string {
  return e.recId ? `${e.href}|${e.recId}` : e.href;
}

function sameCalContent(a: CalEvent, b: CalEvent): boolean {
  return (
    a.title === b.title &&
    // 終日は開始時刻の正規化が経路で揺れる（00:00 / 18:00）ため日付で比べる
    (a.allDay && b.allDay
      ? a.start.slice(0, 10) === b.start.slice(0, 10)
      : a.start.slice(0, 16) === b.start.slice(0, 16)) &&
    // 終日予定の終了は経路で正規化が揺れる（当日末 / 翌日0時）ため日付で比べる
    (a.allDay && b.allDay
      ? a.end.slice(0, 10) === b.end.slice(0, 10) ||
        Math.abs(Date.parse(a.end) - Date.parse(b.end)) <= 86400000
      : a.end.slice(0, 16) === b.end.slice(0, 16)) &&
    a.allDay === b.allDay &&
    (a.location || '') === (b.location || '') &&
    (a.url || '') === (b.url || '') &&
    (a.notes || '') === (b.notes || '') &&
    (a.alarmMin ?? null) === (b.alarmMin ?? null) &&
    a.calendar === b.calendar
  );
}

interface PendingUpsert {
  id: number;
  events: CalEvent[];
  at: number;
}
interface PendingDelete {
  id: number;
  keys: Set<string>;
  hrefs: Set<string>;
  dates: string[];
  at: number;
}

// サーバー側キャッシュの遅れ（最大でも数分）より長く楽観表示を守る。
// サーバーが追いついた時点で確定して外れるため、長めでも実害はない
const PENDING_TTL_MS = 300000;
let pendingSeq = 0;
const pendingUpserts: PendingUpsert[] = [];
const pendingDeletes: PendingDelete[] = [];

function prunePending(now: number): void {
  for (let i = pendingUpserts.length - 1; i >= 0; i--) {
    if (now - pendingUpserts[i].at > PENDING_TTL_MS) pendingUpserts.splice(i, 1);
  }
  for (let i = pendingDeletes.length - 1; i >= 0; i--) {
    if (now - pendingDeletes[i].at > PENDING_TTL_MS) pendingDeletes.splice(i, 1);
  }
}

export interface CalPendingRequest {
  kind: 'add' | 'edit' | 'delete' | 'copy';
  local?: CalEvent[];
  ev?: CalEvent;
  scope?: 'single' | 'occurrence' | 'series';
}

/**
 * 保存の楽観書き込みと同時に台帳へ登録する。戻り値の id は、保存失敗時
 * の unregisterCalPending 用。resultingEvents は楽観適用後の全イベント
 * （編集はシリーズ全回ぶんを台帳対象にするため、local だけでなく
 * 適用結果から対象 href のものを拾う）。
 */
export function registerCalPending(
  req: CalPendingRequest,
  resultingEvents?: CalEvent[]
): number {
  const id = ++pendingSeq;
  const now = Date.now();
  prunePending(now);
  if (req.kind === 'delete' && req.ev) {
    const ev = req.ev;
    // 同じ対象への未確定 upsert は削除で打ち消す
    const sameTarget = (e: CalEvent) =>
      req.scope === 'series'
        ? e.href === ev.href
        : calIdentityKey(e) === calIdentityKey(ev);
    for (let i = pendingUpserts.length - 1; i >= 0; i--) {
      const rest = pendingUpserts[i].events.filter((e) => !sameTarget(e));
      if (!rest.length) pendingUpserts.splice(i, 1);
      else if (rest.length !== pendingUpserts[i].events.length) {
        pendingUpserts[i] = { ...pendingUpserts[i], events: rest };
      }
    }
    if (req.scope === 'series') {
      pendingDeletes.push({
        id,
        keys: new Set(),
        hrefs: new Set([ev.href]),
        dates: [ev.start.slice(0, 10)],
        at: now,
      });
    } else {
      pendingDeletes.push({
        id,
        keys: new Set([calIdentityKey(ev)]),
        hrefs: new Set(),
        dates: [ev.start.slice(0, 10)],
        at: now,
      });
    }
    return id;
  }
  const ups =
    req.kind === 'edit' && req.ev && resultingEvents
      ? resultingEvents.filter((e) => e.href === req.ev!.href)
      : req.local || [];
  if (!ups.length) return id;
  const ids = new Set(ups.map(calIdentityKey));
  const hrefs = new Set(ups.map((e) => e.href));
  // 同一対象の古い upsert は新しいもので置き換える
  for (let i = pendingUpserts.length - 1; i >= 0; i--) {
    const rest = pendingUpserts[i].events.filter(
      (e) => !ids.has(calIdentityKey(e))
    );
    if (!rest.length) pendingUpserts.splice(i, 1);
    else if (rest.length !== pendingUpserts[i].events.length) {
      pendingUpserts[i] = { ...pendingUpserts[i], events: rest };
    }
  }
  // 同一対象の tombstone は upsert で打ち消す（削除→再編集など）
  for (let i = pendingDeletes.length - 1; i >= 0; i--) {
    const d = pendingDeletes[i];
    for (const k of Array.from(d.keys)) if (ids.has(k)) d.keys.delete(k);
    for (const h of Array.from(d.hrefs)) if (hrefs.has(h)) d.hrefs.delete(h);
    if (!d.keys.size && !d.hrefs.size) pendingDeletes.splice(i, 1);
  }
  pendingUpserts.push({ id, events: ups, at: now });
  return id;
}

/** 対象イベントに一致する台帳を全て外す（キューの恒久失敗・破棄時） */
export function unregisterCalPendingMatching(req: CalPendingRequest): void {
  const targets = new Set<string>();
  const hrefs = new Set<string>();
  for (const e of req.local || []) {
    targets.add(calIdentityKey(e));
    hrefs.add(e.href);
  }
  if (req.ev) {
    targets.add(calIdentityKey(req.ev));
    hrefs.add(req.ev.href);
  }
  for (let i = pendingUpserts.length - 1; i >= 0; i--) {
    const rest = pendingUpserts[i].events.filter(
      (e) => !targets.has(calIdentityKey(e)) && !hrefs.has(e.href)
    );
    if (!rest.length) pendingUpserts.splice(i, 1);
    else if (rest.length !== pendingUpserts[i].events.length) {
      pendingUpserts[i] = { ...pendingUpserts[i], events: rest };
    }
  }
  for (let i = pendingDeletes.length - 1; i >= 0; i--) {
    const d = pendingDeletes[i];
    for (const k of Array.from(d.keys)) if (targets.has(k)) d.keys.delete(k);
    for (const h of Array.from(d.hrefs)) if (hrefs.has(h)) d.hrefs.delete(h);
    if (!d.keys.size && !d.hrefs.size) pendingDeletes.splice(i, 1);
  }
}

/** 保存リクエストの失敗時: 台帳から外す（表示の巻き戻しは呼び出し側） */
export function unregisterCalPending(id: number): void {
  for (let i = pendingUpserts.length - 1; i >= 0; i--) {
    if (pendingUpserts[i].id === id) pendingUpserts.splice(i, 1);
  }
  for (let i = pendingDeletes.length - 1; i >= 0; i--) {
    if (pendingDeletes[i].id === id) pendingDeletes.splice(i, 1);
  }
}

// ---------- 取得とマージ ----------

/** ディスク復元されたが今セッションでまだ再取得していない週 */
const staleWeeks = new Set<string>();
/** 画面が表示対象にしている週（キャッシュ削除後の再取得対象） */
const wantedWeeks = new Set<string>();
const inflight = new Map<string, Promise<boolean>>();
/**
 * Phase 42: 全再同期／キャッシュ削除より前に飛んでいた取得が、後から
 * 古い内容で上書きしないための世代番号。再同期開始時に進め、古い世代の
 * 応答は破棄する（その週が表示対象なら再同期後に取り直す）。
 */
let calGeneration = 0;
let resyncInflight: Promise<void> | null = null;

/**
 * Phase 28: サーバー応答に同一実施回が二重に含まれていた場合の防御。
 * iCloud 側に RECURRENCE-ID の異なる上書きが複数残ると、同じ uid・開始・
 * 終了の実施回が2件返り、時間割で同じ予定が横並びに潰れて描かれた
 * （2026-12-04 の移動）。サーバー側でも除去するが、キャッシュ経由の
 * 旧応答にも効くよう取り込み時にも落とす。マスターの元の回に紐づく
 * 側（recId が開始時刻と異なるもの）を優先して残す。
 */
function dedupeFreshEvents(events: CalEvent[]): CalEvent[] {
  const seen = new Map<string, number>();
  const out: CalEvent[] = [];
  for (const ev of events) {
    if (!ev.uid) {
      out.push(ev);
      continue;
    }
    const key = `${ev.uid}|${ev.start}|${ev.end}`;
    const prevIdx = seen.get(key);
    if (prevIdx === undefined) {
      seen.set(key, out.length);
      out.push(ev);
      continue;
    }
    const prev = out[prevIdx];
    const prevSelf = !!prev.recId && prev.recId === prev.start;
    const curSelf = !!ev.recId && ev.recId === ev.start;
    if (prevSelf && !curSelf) out[prevIdx] = ev;
  }
  return out;
}

/** 取得範囲 [from, to] と重なる既存予定を fresh で置き換える */
function mergeRange(
  base: CalEvent[],
  freshIn: CalEvent[],
  from: string,
  to: string
): CalEvent[] {
  const fresh = dedupeFreshEvents(freshIn);
  // 終日は日付単位で照合する（楽観 temp の 00:00 開始と実イベントの
  // 18:00 開始が一致せず複製表示になるのを防ぐ）
  const key = (e: CalEvent) =>
    e.allDay
      ? `${e.title}|allday|${e.start.slice(0, 10)}`
      : `${e.title}|${e.start.slice(0, 16)}|${e.end.slice(0, 16)}`;
  prunePending(Date.now());

  // Phase 12: 削除 tombstone の照合。サーバー結果にまだ残っている対象は
  // 未反映として落とし続ける。取得範囲が削除日を含み、結果に無ければ
  // サーバー側でも消えた = 確定として台帳から外す。
  let freshKept = fresh;
  for (let i = pendingDeletes.length - 1; i >= 0; i--) {
    const d = pendingDeletes[i];
    const hit = (e: CalEvent) =>
      d.keys.has(calIdentityKey(e)) || d.hrefs.has(e.href);
    if (fresh.some(hit)) {
      freshKept = freshKept.filter((e) => !hit(e));
    } else if (d.dates.some((dt) => from <= dt && dt <= to)) {
      pendingDeletes.splice(i, 1);
    }
  }

  // Phase 12: upsert の確定判定。同一 identity + 同内容（一時イベントは
  // 内容キー一致）がサーバー結果に現れたものは確定として台帳から外し、
  // まだ現れていない/古い内容のものは未確定として後段で優先適用する。
  const pendingEvents: CalEvent[] = [];
  for (let i = pendingUpserts.length - 1; i >= 0; i--) {
    const u = pendingUpserts[i];
    const rest: CalEvent[] = [];
    for (const ev of u.events) {
      const isTemp = isTempHref(ev.href);
      const hit = isTemp
        ? freshKept.find((f) => key(f) === key(ev))
        : freshKept.find((f) => calIdentityKey(f) === calIdentityKey(ev));
      if (hit && (isTemp || sameCalContent(hit, ev))) {
        // サーバーが追いついた → 確定（この楽観イベントは台帳から外れる）
      } else {
        rest.push(ev);
        pendingEvents.push(ev);
      }
    }
    if (!rest.length) pendingUpserts.splice(i, 1);
    else if (rest.length !== u.events.length) {
      pendingUpserts[i] = { ...u, events: rest };
    }
  }

  const freshKeys = new Set(freshKept.map(key));
  const kept = base.filter((e) => {
    if (isTempHref(e.href)) {
      // 楽観表示中の一時イベントは、同じ内容の実イベントが来たら置き換える
      return !freshKeys.has(key(e));
    }
    const s = e.start.slice(0, 10);
    const en = e.end.slice(0, 10);
    return en < from || s > to; // 取得範囲と重ならないものだけ残す
  });
  let merged = [...kept, ...freshKept];
  // tombstone は base 由来の残存にも効かせる
  if (pendingDeletes.length) {
    merged = merged.filter(
      (e) =>
        !pendingDeletes.some(
          (d) => d.keys.has(calIdentityKey(e)) || d.hrefs.has(e.href)
        )
    );
  }
  // 未確定 upsert を優先適用（同一 identity があれば差し替え、無ければ挿入）
  for (const ev of pendingEvents) {
    const idx = merged.findIndex(
      (m) => calIdentityKey(m) === calIdentityKey(ev)
    );
    if (idx >= 0) merged[idx] = ev;
    else merged.push(ev);
  }
  return merged.sort((a, b) =>
    a.start < b.start ? -1 : a.start > b.start ? 1 : 0
  );
}

async function fetchRange(
  from: string,
  to: string,
  weeks: string[]
): Promise<boolean> {
  const id = `${from}..${to}`;
  const existing = inflight.get(id);
  if (existing) return existing;
  const generation = calGeneration;
  const p = (async () => {
    try {
      const j = await fetchCalendarRouted(from, to);
      // Phase 42: 全再同期／キャッシュ削除をまたいだ古い応答は破棄する
      if (generation !== calGeneration) return false;
      const events = mergeRange(state.data?.events || [], j.events, from, to);
      for (const w of weeks) staleWeeks.delete(w);
      emit({
        data: {
          events,
          calendars: j.calendars || state.data?.calendars || [],
        },
        loadedWeeks: Array.from(new Set([...state.loadedWeeks, ...weeks])),
        err: '',
      });
      persist();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        unauthorizedHandler?.();
        return false;
      }
      // データが何も無いときだけエラー表示に使う（既存表示は壊さない）
      if (!state.data && generation === calGeneration) {
        emit({ ...state, err: '予定の読み込みに失敗しました' });
      }
      return false;
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, p);
  return p;
}

/**
 * 表示週のデータを用意する。未取得なら前後1週まとめて取得（週移動が
 * だいたい即時になる）。復元キャッシュの週は表示済みのまま裏で更新する。
 */
export function ensureCalWeek(monday: string): void {
  wantedWeeks.add(monday);
  if (!state.loadedWeeks.includes(monday)) {
    void fetchRange(addDays(monday, -7), addDays(monday, 13), [
      addDays(monday, -7),
      monday,
      addDays(monday, 7),
    ]);
  } else if (staleWeeks.has(monday)) {
    staleWeeks.delete(monday);
    void fetchRange(monday, addDays(monday, 6), [monday]);
  }
}

/**
 * 編集後の整合用／引っ張り再同期用: 表示週だけを強制的に取り直す。
 * 戻り値は取得成否（引っ張り再同期のスピナーと失敗表示に使う）。
 * カレンダーページでこれを実行すれば、同じストアを読む時間割も
 * 次に開いたときに新しい予定で描かれる（時間割内には引っ張り操作を
 * 付けない — ドラッグ等のジェスチャ競合を避けるため）。
 */
export function refreshCalWeek(monday: string): Promise<boolean> {
  wantedWeeks.add(monday);
  return fetchRange(monday, addDays(monday, 6), [monday]);
}

/**
 * Phase 42: 設定の「すべて再同期」用に、予定キャッシュを捨てて
 * 既知の全週（取得済み＋表示対象＋今週前後）をサーバーから取り直す。
 * - 永続キャッシュ（AsyncStorage）は先に削除し、成功後に新しい内容で
 *   保存し直す。ログイン状態と設定には触らない。
 * - 取得が全部成功するまで現在の表示は壊さない。失敗したら throw し、
 *   呼び出し側が失敗として表示する。
 * - 未確定の楽観ミューテーション台帳は保持する（保存直後に再同期しても
 *   iCloud 反映前の古い内容へスナップバックしないため）。
 * - 時間割はこのストアを読むだけなので、ここで更新すれば次に開いた
 *   時間割にも新しい予定が出る。
 */
export function resyncCalendar(): Promise<void> {
  if (resyncInflight) return resyncInflight;
  const run = (async () => {
    calGeneration++;
    const generation = calGeneration;
    const currentMonday = mondayOf(todayJst());
    const weekSet = new Set<string>([
      ...state.loadedWeeks,
      ...wantedWeeks,
      addDays(currentMonday, -7),
      currentMonday,
      addDays(currentMonday, 7),
    ]);
    const weeks = Array.from(weekSet).sort();

    // 連続した週をまとめ、長すぎる範囲は最大9週ごとに分けて取得する
    const ranges: { from: string; to: string; weeks: string[] }[] = [];
    for (const week of weeks) {
      const last = ranges[ranges.length - 1];
      if (
        last &&
        last.weeks.length < 9 &&
        addDays(last.weeks[last.weeks.length - 1], 7) === week
      ) {
        last.weeks.push(week);
        last.to = addDays(week, 6);
      } else {
        ranges.push({ from: week, to: addDays(week, 6), weeks: [week] });
      }
    }

    try {
      await AsyncStorage.removeItem(CACHE_KEY);
    } catch {
      /* 消せなくても再取得と上書き保存で置き換える */
    }

    let responses: CalResponse[];
    try {
      responses = await Promise.all(
        ranges.map((r) => fetchCalendarRouted(r.from, r.to))
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) unauthorizedHandler?.();
      throw e;
    }
    if (generation !== calGeneration) {
      throw new Error('calendar resync superseded');
    }

    // 古いメモリ内容は持ち越さず、取得範囲ぶんだけで組み立て直す。
    // mergeRange が未確定 upsert / 削除 tombstone を優先適用する。
    let events: CalEvent[] = [];
    let calendars = state.data?.calendars || [];
    ranges.forEach((range, i) => {
      events = mergeRange(events, responses[i].events, range.from, range.to);
      if (responses[i].calendars?.length) calendars = responses[i].calendars;
    });
    for (const week of weeks) staleWeeks.delete(week);
    emit({
      data: { events, calendars },
      loadedWeeks: weeks,
      err: '',
    });
    await persistNow();

    // 再同期中に新しく表示対象になった週（古い世代として破棄された
    // 取得を含む）は、ここで取り直して空白を残さない。
    for (const week of wantedWeeks) {
      if (!state.loadedWeeks.includes(week)) ensureCalWeek(week);
    }
  })();
  const tracked: Promise<void> = run.finally(() => {
    if (resyncInflight === tracked) resyncInflight = null;
  });
  resyncInflight = tracked;
  return tracked;
}

/**
 * 楽観ミューテーション用: 予定の一覧全体を差し替える
 * （useEventMutations の setCal と互換の使い方をする）。
 */
export function replaceCalData(resp: CalResponse): void {
  emit({ ...state, data: resp });
  persist();
}

// ---------- キャッシュ削除（設定タブの「キャッシュを削除」用） ----------

/**
 * カレンダーデータのキャッシュだけを消す。ログイントークンと
 * ユーザー設定は別の保存領域（dash_token / pref_*）なので触らない。
 * 削除後は、表示中の週を表示が真っ白にならないよう裏で取り直す。
 */
export async function clearCalCache(): Promise<void> {
  calGeneration++;
  try {
    await AsyncStorage.removeItem(CACHE_KEY);
  } catch {
    /* 消せなくてもメモリ側は空にする */
  }
  staleWeeks.clear();
  pendingUpserts.length = 0;
  pendingDeletes.length = 0;
  emit({ data: null, loadedWeeks: [], err: '' });
  for (const w of wantedWeeks) {
    void fetchRange(addDays(w, -7), addDays(w, 13), [
      addDays(w, -7),
      w,
      addDays(w, 7),
    ]);
  }
}

// ---------- 取得元（Worker / EventKit）の切り替え（Phase 44） ----------

/**
 * 取得元が変わったときの後始末。別経路の href を持つキャッシュと
 * 未確定台帳を捨て、表示中の週を新しい取得元で取り直す。
 */
export async function resetCalForSourceSwitch(): Promise<void> {
  hydratedSource = getCalSource();
  await clearCalCache();
}

/**
 * 起動時の取得元解決（hydrateCalCache の後に呼ぶ）。
 * 復元したキャッシュの取得元と現在の取得元が食い違う場合
 * （権限を取り消された、トグル変更が別セッションで起きた等）は
 * キャッシュを破棄して取り直す。
 */
export async function initCalendarSource(): Promise<void> {
  const source = await initCalSource();
  if (hydratedSource && hydratedSource !== source) {
    await resetCalForSourceSwitch();
  }
}
