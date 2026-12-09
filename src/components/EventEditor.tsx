import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  CalEvent,
  EventForm,
  formFromEvent,
  payloadFromForm,
} from '../lib/api';
import {
  calAdd,
  calCopy,
  calDelete,
  calUpdate,
  queuedFlashText,
} from '../lib/calendarApi';
import { errorReason } from '../lib/errors';
import { CalWritePayload } from '../lib/eventKitMap';
import { addDays, fmtDurMin } from '../lib/date';
import { tempHref, toIsoLocal } from '../lib/lifeBlocks';
import { C, FONT } from '../lib/theme';
import type { EventSaveRequest } from '../lib/useEventMutations';
import { DelButton } from './EditPopups';
import {
  DateField,
  Fld,
  Input,
  MultiDateField,
  PickerField,
  Popup,
  Seg,
  SwitchRow,
  TimeField,
  UnitInput,
} from './fields';
import { Btn } from './ui';

export const FREQ_OPTS: [string, string][] = [
  ['none', 'なし'],
  ['DAILY', '毎日'],
  ['WEEKLY', '毎週'],
  ['MONTHLY', '毎月'],
  ['YEARLY', '毎年'],
];
export const BYDAY_OPTS: [string, string][] = [
  ['MO', '月'],
  ['TU', '火'],
  ['WE', '水'],
  ['TH', '木'],
  ['FR', '金'],
  ['SA', '土'],
  ['SU', '日'],
];
export const ALARM_LABELS = [
  'なし',
  '予定時間',
  '5分前',
  '15分前',
  '30分前',
  '1時間前',
  '2時間前',
  '1日前',
];
export const ALARM_VALUES = ['', '0', '5', '15', '30', '60', '120', '1440'];

function durMinutes(f: EventForm): number {
  const a = Date.parse(f.startDT + ':00+09:00');
  const b = Date.parse(f.endDT + ':00+09:00');
  return Math.round((b - a) / 60000);
}

/** 楽観表示用: フォームのペイロードから画面表示用の一時イベントを作る */
const errReason = errorReason;

function localEventFromPayload(
  p: ReturnType<typeof payloadFromForm>,
  calendarName: string,
  calendars: { name: string; href: string; color: string }[],
  calendarHref: string | null
): CalEvent {
  const href = tempHref();
  return {
    href,
    uid: href,
    title: p.title,
    calendar: calendarName,
    color: calendars.find((c) => c.name === calendarName)?.color || '',
    allDay: p.allDay,
    recurring: !!p.rrule,
    start: toIsoLocal(p.start as string),
    end: toIsoLocal(p.end as string),
    recId: null,
    calendarHref: calendarHref || '',
    location: p.location,
    url: p.url,
    notes: p.notes,
    alarmMin: p.alarmMin,
    rrule: p.rrule,
  };
}

export function EventFields({
  f,
  setF,
  calendars,
  showCalendar,
  lockType,
  lockRecur,
  showMulti,
}: {
  f: EventForm;
  setF: (f: EventForm) => void;
  calendars: { name: string; href: string; color: string }[];
  showCalendar: boolean;
  lockType?: boolean;
  lockRecur?: boolean;
  /** 複数日まとめて追加（Web 版 showMulti、追加ポップだけ true） */
  showMulti?: boolean;
}) {
  const calNames = calendars.map((c) => c.name);
  const alarmLabel =
    ALARM_LABELS[Math.max(0, ALARM_VALUES.indexOf(f.alarm))];
  const dur = durMinutes(f);
  const shiftEnd = (delta: number) => {
    const nd = Math.max(30, dur + delta);
    const base = Date.parse(f.startDT + ':00+09:00') + nd * 60000;
    const d = new Date(base + 9 * 3600 * 1000);
    const p = (x: number) => String(x).padStart(2, '0');
    const endDT = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
    setF({ ...f, endDT });
  };
  return (
    <View>
      {showCalendar && calNames.length > 0 && (
        <Fld label="カレンダー">
          <PickerField
            value={f.calendarName}
            options={calNames}
            onChange={(v) => setF({ ...f, calendarName: v })}
          />
        </Fld>
      )}
      <Fld label="タイトル">
        <Input
          value={f.title}
          onChangeText={(t) => setF({ ...f, title: t })}
          placeholder="予定の名前"
        />
      </Fld>
      <SwitchRow
        label="終日予定"
        value={f.allDay}
        disabled={lockType}
        onChange={(v) => setF({ ...f, allDay: v })}
      />
      {showMulti && (
        <SwitchRow
          label="複数の日付に追加"
          value={!!f.multi}
          onChange={(v) => setF({ ...f, multi: v })}
        />
      )}
      {showMulti && f.multi ? (
        <Fld label="日付（複数選択）">
          <MultiDateField
            dates={f.multiDates}
            onChange={(ds) => setF({ ...f, multiDates: ds })}
          />
        </Fld>
      ) : null}
      {/* Web 版と同じ分岐: 終日 or 複数日モードでは日付欄（複数日モードでは隠す）、
          時間指定では開始/終了/長さを常に出す */}
      {(f.allDay || (showMulti && f.multi)) && !(showMulti && f.multi) ? (
        <>
          <Fld label="開始日">
            <DateField
              value={f.startD}
              onChange={(v) => v && setF({ ...f, startD: v })}
              contextLabel={f.title || '予定'}
            />
          </Fld>
          <Fld label="終了日">
            <DateField
              value={f.endD}
              onChange={(v) => v && setF({ ...f, endD: v })}
              contextLabel={f.title || '予定'}
            />
          </Fld>
        </>
      ) : null}
      {!f.allDay && (
        <>
          <Fld label="開始">
            <View style={styles.dtRow}>
              <DateField
                value={f.startDT.slice(0, 10)}
                onChange={(d) => d && setF({ ...f, startDT: d + f.startDT.slice(10) })}
                contextLabel={f.title || '予定'}
              />
              <TimeField
                value={f.startDT.slice(11, 16)}
                onChange={(t) => setF({ ...f, startDT: f.startDT.slice(0, 11) + t })}
                contextLabel={f.title || '予定'}
              />
            </View>
          </Fld>
          <Fld label="終了">
            <View style={styles.dtRow}>
              <DateField
                value={f.endDT.slice(0, 10)}
                onChange={(d) => d && setF({ ...f, endDT: d + f.endDT.slice(10) })}
                contextLabel={f.title || '予定'}
              />
              <TimeField
                value={f.endDT.slice(11, 16)}
                onChange={(t) => setF({ ...f, endDT: f.endDT.slice(0, 11) + t })}
                contextLabel={f.title || '予定'}
              />
            </View>
          </Fld>
          <Fld label="長さ">
            <View style={styles.durRow}>
              <Btn small label="−30分" onPress={() => shiftEnd(-30)} />
              <Text style={styles.durVal}>{fmtDurMin(dur)}</Text>
              <Btn small label="＋30分" onPress={() => shiftEnd(30)} />
            </View>
          </Fld>
        </>
      )}
      {f.allDay && showMulti && f.multi && (
        <Text style={styles.note}>選んだ日付それぞれに1日ずつ追加</Text>
      )}
      {!f.allDay && showMulti && f.multi && (
        <Text style={styles.note}>
          時刻は開始・終了の欄の時刻が、選んだ日付それぞれに使われます
        </Text>
      )}
      <Fld label="繰り返し">
        <Seg
          value={f.freq}
          options={FREQ_OPTS}
          disabled={lockRecur}
          onChange={(v) => setF({ ...f, freq: v })}
        />
      </Fld>
      {lockRecur && (
        <Text style={styles.note}>
          繰り返しの設定は「今後すべて」のときだけ変更できます
        </Text>
      )}
      {f.freq !== 'none' && !lockRecur && (
        <>
          {f.freq === 'WEEKLY' && (
            <View style={styles.dayChips}>
              {BYDAY_OPTS.map(([v, l]) => {
                const on = f.byday.includes(v);
                return (
                  <Pressable
                    key={v}
                    style={[styles.dayChip, on && styles.dayChipOn]}
                    onPress={() =>
                      setF({
                        ...f,
                        byday: on
                          ? f.byday.filter((d) => d !== v)
                          : [...f.byday, v],
                      })
                    }
                  >
                    <Text style={[styles.dayChipText, on && { color: '#fff' }]}>
                      {l}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          <Fld label="間隔">
            <UnitInput
              value={f.interval}
              onChangeText={(t) => setF({ ...f, interval: t })}
              keyboardType="number-pad"
              unit={
                f.freq === 'DAILY'
                  ? '日ごと'
                  : f.freq === 'WEEKLY'
                    ? '週ごと'
                    : f.freq === 'MONTHLY'
                      ? '月ごと'
                      : '年ごと'
              }
            />
          </Fld>
          <Fld label="繰り返しの終了">
            <Seg
              value={f.untilMode}
              options={[
                ['none', 'なし'],
                ['date', '日付まで'],
                ['count', '回数'],
              ]}
              onChange={(v) =>
                setF({
                  ...f,
                  untilMode: v,
                  until: v === 'date' && !f.until ? f.startD : f.until,
                })
              }
            />
          </Fld>
          {f.untilMode === 'date' && (
            <Fld label="終了日">
              <DateField
                value={f.until}
                onChange={(v) => v && setF({ ...f, until: v })}
              />
            </Fld>
          )}
          {f.untilMode === 'count' && (
            <Fld label="回数">
              <UnitInput
                value={f.count}
                onChangeText={(t) => setF({ ...f, count: t })}
                keyboardType="number-pad"
                unit="回"
              />
            </Fld>
          )}
        </>
      )}
      <Fld label="通知アラーム">
        <PickerField
          value={alarmLabel}
          options={ALARM_LABELS}
          onChange={(v) =>
            setF({
              ...f,
              alarm: ALARM_VALUES[Math.max(0, ALARM_LABELS.indexOf(v))],
            })
          }
        />
      </Fld>
      <Fld label="場所">
        <Input
          value={f.location}
          onChangeText={(t) => setF({ ...f, location: t })}
          placeholder="場所（任意）"
        />
      </Fld>
      <Fld label="URL">
        <Input
          value={f.url}
          onChangeText={(t) => setF({ ...f, url: t })}
          placeholder="URL（任意）"
          autoCapitalize="none"
        />
      </Fld>
      <Fld label="メモ">
        <Input
          style={{ minHeight: 76, textAlignVertical: 'top' }}
          value={f.notes}
          onChangeText={(t) => setF({ ...f, notes: t })}
          placeholder="メモ（任意）"
          multiline
        />
      </Fld>
    </View>
  );
}

/* ---------- 追加ポップアップ ---------- */
export function EventAddPopup({
  visible,
  calendars,
  today,
  init,
  onClose,
  onDone,
  onRequestSave,
}: {
  visible: boolean;
  calendars: { name: string; href: string; color: string }[];
  today: string;
  init?: { startDT: string; endDT: string };
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Phase 7 楽観保存: 渡された場合は API を待たず即時反映する */
  onRequestSave?: (req: EventSaveRequest) => void;
}) {
  // 開くたびに Form を作り直し（key=開いた回数）、閉じても退場アニメーションの
  // 間は残す（visible を Popup へ伝播）
  const [cycle, setCycle] = useState(0);
  const [everOpened, setEverOpened] = useState(visible);
  const prevVisible = useRef(visible);
  useEffect(() => {
    if (visible && !prevVisible.current) {
      setCycle((c) => c + 1);
      setEverOpened(true);
    }
    prevVisible.current = visible;
  }, [visible]);
  if (!everOpened) return null;
  return (
    <EventAddForm
      key={cycle}
      visible={visible}
      calendars={calendars}
      today={today}
      init={init}
      onClose={onClose}
      onDone={onDone}
      onRequestSave={onRequestSave}
    />
  );
}

function EventAddForm({
  visible,
  calendars,
  today,
  init,
  onClose,
  onDone,
  onRequestSave,
}: {
  visible: boolean;
  calendars: { name: string; href: string; color: string }[];
  today: string;
  init?: { startDT: string; endDT: string };
  onClose: () => void;
  onDone: (msg: string) => void;
  onRequestSave?: (req: EventSaveRequest) => void;
}) {
  const [f, setF] = useState<EventForm>(() => ({
    calendarName: '計画',
    title: '',
    allDay: false,
    startDT: init?.startDT || today + 'T20:00',
    endDT: init?.endDT || today + 'T21:00',
    startD: today,
    endD: today,
    freq: 'none',
    interval: '1',
    byday: [],
    untilMode: 'none',
    until: '',
    count: '7',
    alarm: '',
    location: '',
    url: '',
    notes: '',
    multi: false,
    multiDates: [],
  }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const add = async () => {
    if (!f.title.trim()) {
      setErr('タイトルを入力してください');
      return;
    }
    if (f.allDay && f.endD < f.startD) {
      setErr('終了日は開始日以降にしてください');
      return;
    }
    const base = payloadFromForm(f);
    // Web 版と同じ: 複数日モードで日付が選ばれているときは end<=start を許す
    // （日を跨ぐ時刻は翌日に回す）
    if (!f.allDay && !(f.multi && f.multiDates.length) && base.end <= base.start) {
      setErr('終了は開始より後にしてください');
      return;
    }
    if (f.multi && !f.multiDates.length) {
      setErr('日付を選んでください');
      return;
    }
    const href = calendars.find((c) => c.name === f.calendarName)?.href || null;
    // ペイロードを先に全部組み立てる（単体 / 複数日）
    const payloads: Record<string, unknown>[] = [];
    if (f.multi && f.multiDates.length) {
      for (const d of [...f.multiDates].sort()) {
        const p = { ...base, calendarHref: href };
        if (f.allDay) {
          p.start = d;
          p.end = addDays(d, 1);
        } else {
          p.start = d + f.startDT.slice(10);
          p.end = d + f.endDT.slice(10);
          if (p.end <= p.start) p.end = addDays(d, 1) + f.endDT.slice(10);
        }
        payloads.push(p);
      }
    } else {
      payloads.push({ ...base, calendarHref: href });
    }
    const msg =
      f.multi && f.multiDates.length
        ? `${f.multiDates.length}日に予定を追加しました（${f.calendarName}）`
        : `予定を追加しました（${f.calendarName}カレンダー）`;
    if (onRequestSave) {
      // 描画優先: API を待たず、楽観イベントを即時反映して閉じる
      onRequestSave({
        kind: 'add',
        payloads,
        local: payloads.map((p) =>
          localEventFromPayload(
            p as ReturnType<typeof payloadFromForm>,
            f.calendarName,
            calendars,
            href
          )
        ),
        msg,
      });
      return;
    }
    setBusy(true);
    try {
      // Web 版と同じく、選んだ日付ごとに順に呼ぶ（Phase 44: 経路振り分け＋キュー）
      let queuedText = '';
      for (const p of payloads) {
        const r = await calAdd(p as unknown as CalWritePayload);
        if (r.status === 'queued') queuedText = queuedFlashText(r);
      }
      onDone(queuedText || msg);
    } catch (e) {
      setErr('追加に失敗しました' + errReason(e));
    }
    setBusy(false);
  };
  return (
    <Popup
      visible={visible}
      wide
      title="予定を追加"
      onClose={onClose}
      onConfirm={add}
      confirmDisabled={busy}
    >
      <EventFields f={f} setF={setF} calendars={calendars} showCalendar showMulti />
      {err ? <Text style={styles.err}>{err}</Text> : null}
      {/* Phase 9: 保存は右上の ✓。下のボタンはキャンセル（閉じるだけ） */}
      <Btn
        variant="ghost"
        label="キャンセル"
        onPress={onClose}
        style={{ marginTop: 16 }}
      />
    </Popup>
  );
}

/* ---------- 編集ポップアップ ---------- */
export function EventEditPopup({
  ev,
  calendars,
  onClose,
  onDone,
  onRequestSave,
}: {
  ev: CalEvent | null;
  calendars: { name: string; href: string; color: string }[];
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Phase 7 楽観保存: 渡された場合は API を待たず即時反映する */
  onRequestSave?: (req: EventSaveRequest) => void;
}) {
  // EditPopups と同じく、最後の予定を保持して退場アニメーションを残す
  const [last, setLast] = useState<CalEvent | null>(ev);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (ev) setLast(ev);
  }, [ev]);
  if (!last) return null;
  return (
    <EventEditForm
      key={last.href + (last.recId || '')}
      ev={last}
      visible={!!ev}
      calendars={calendars}
      onClose={onClose}
      onDone={onDone}
      onRequestSave={onRequestSave}
    />
  );
}

function EventEditForm({
  ev,
  visible,
  calendars,
  onClose,
  onDone,
  onRequestSave,
}: {
  ev: CalEvent;
  visible: boolean;
  calendars: { name: string; href: string; color: string }[];
  onClose: () => void;
  onDone: (msg: string) => void;
  onRequestSave?: (req: EventSaveRequest) => void;
}) {
  const [f, setF] = useState<EventForm>(() => formFromEvent(ev));
  const [scopeSel, setScopeSel] = useState<'occurrence' | 'series'>('occurrence');
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [err, setErr] = useState('');
  // 開くたびに初期状態へ（Web は開くたびにマウントし直す）
  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setF(formFromEvent(ev));
      setScopeSel('occurrence');
      setConfirmDel(false);
      setErr('');
    }
  }, [visible, ev]);
  const scope = !ev.recurring ? 'single' : scopeSel;
  const occStart = ev.recId || ev.start;
  const save = async () => {
    if (!f.title.trim()) {
      setErr('タイトルを入力してください');
      return;
    }
    if (f.allDay && f.endD < f.startD) {
      setErr('終了日は開始日以降にしてください');
      return;
    }
    if (!f.allDay && f.endDT <= f.startDT) {
      setErr('終了は開始より後にしてください');
      return;
    }
    const p = payloadFromForm(f);
    const body: Record<string, unknown> = { href: ev.href, scope, occStart, ...p };
    if (scope === 'occurrence') {
      delete body.rrule;
      body.allDay = ev.allDay;
    } else {
      const target = calendars.find((c) => c.name === f.calendarName);
      if (target && ev.calendarHref && target.href !== ev.calendarHref) {
        body.calendarHref = target.href;
      }
    }
    if (onRequestSave) {
      // 描画優先: この回の表示を即時差し替えて閉じる（API は裏で実行）
      const local: CalEvent = {
        ...ev,
        title: p.title,
        start: toIsoLocal(p.start as string),
        end: toIsoLocal(p.end as string),
        location: p.location,
        url: p.url,
        notes: p.notes,
        alarmMin: p.alarmMin,
        ...(scope === 'series'
          ? { rrule: p.rrule, allDay: p.allDay }
          : { allDay: ev.allDay }),
        // 単発の種類変更でも即時描画と台帳照合が新カレンダーで合うよう、
        // カレンダー系フィールドは occurrence 以外すべてフォーム値にする
        ...(scope !== 'occurrence'
          ? {
              calendar: f.calendarName,
              calendarHref:
                (body.calendarHref as string | undefined) ?? ev.calendarHref,
              color:
                calendars.find((c) => c.name === f.calendarName)?.color ??
                ev.color,
            }
          : {}),
      };
      onRequestSave({
        kind: 'edit',
        payloads: [body],
        local: [local],
        ev,
        scope,
        msg: '予定を変更しました',
      });
      return;
    }
    setBusy(true);
    try {
      const r = await calUpdate(body as unknown as CalWritePayload, { ev });
      onDone(
        r.status === 'queued' ? queuedFlashText(r) : '予定を変更しました'
      );
    } catch (e) {
      setErr('保存に失敗しました' + errReason(e));
    }
    setBusy(false);
  };
  const copy = async () => {
    if (onRequestSave) {
      const href = tempHref();
      onRequestSave({
        kind: 'copy',
        local: [{ ...ev, href, uid: href, recId: null, recurring: false, rrule: null }],
        ev,
        msg: '予定をコピーしました',
      });
      return;
    }
    setBusy(true);
    try {
      const r = await calCopy(ev);
      onDone(
        r.status === 'queued' ? queuedFlashText(r) : '予定をコピーしました'
      );
    } catch (e) {
      setErr('コピーに失敗しました' + errReason(e));
    }
    setBusy(false);
  };
  const del = async () => {
    if (onRequestSave) {
      onRequestSave({
        kind: 'delete',
        ev,
        scope,
        msg: '予定を削除しました',
      });
      return;
    }
    setBusy(true);
    try {
      const r = await calDelete({ href: ev.href, scope, occStart }, { ev });
      onDone(
        r.status === 'queued' ? queuedFlashText(r) : '予定を削除しました'
      );
    } catch (e) {
      setErr('削除に失敗しました' + errReason(e));
    }
    setBusy(false);
  };
  return (
    <Popup
      visible={visible}
      wide
      title="予定の編集"
      onClose={onClose}
      onConfirm={save}
      confirmDisabled={busy}
    >
      {ev.recurring && (
        <Fld label="変更する範囲">
          <Seg
            value={scopeSel}
            options={[
              ['occurrence', 'この回だけ'],
              ['series', '今後すべて'],
            ]}
            onChange={(v) => setScopeSel(v)}
          />
          {scopeSel === 'series' && (
            <Text style={styles.note}>
              シリーズ全体に適用されます（開始日もこの回の日付になります）
            </Text>
          )}
        </Fld>
      )}
      <EventFields
        f={f}
        setF={setF}
        calendars={calendars}
        showCalendar={scope !== 'occurrence'}
        lockType={scope === 'occurrence'}
        lockRecur={scope === 'occurrence'}
      />
      {err ? <Text style={styles.err}>{err}</Text> : null}
      {/* Phase 9: 保存は右上の ✓。下のボタンはキャンセル（閉じるだけ） */}
      <Btn
        variant="ghost"
        label="キャンセル"
        onPress={onClose}
        style={{ marginTop: 16 }}
      />
      <View style={styles.actions}>
        <Pressable
          style={styles.copyPill}
          onPress={copy}
          disabled={busy}
          accessibilityLabel="予定をコピー"
        >
          <Text style={styles.copyText}>コピー</Text>
        </Pressable>
        {!confirmDel ? (
          <DelButton
            auto
            label="この予定を削除"
            onPress={() => setConfirmDel(true)}
            disabled={busy}
          />
        ) : (
          <View style={styles.evConfirm}>
            <Text style={styles.evConfirmTxt}>
              {ev.recurring && scopeSel === 'occurrence'
                ? 'この回だけ削除しますか？'
                : '本当に削除しますか？'}
            </Text>
            <Pressable
              style={styles.delGoBtn}
              onPress={del}
              disabled={busy}
              accessibilityLabel="削除する"
            >
              <Text style={styles.delGoText}>削除する</Text>
            </Pressable>
            <Pressable onPress={() => setConfirmDel(false)} disabled={busy} hitSlop={8}>
              <Text style={styles.cancelText}>やめる</Text>
            </Pressable>
          </View>
        )}
      </View>
    </Popup>
  );
}

const styles = StyleSheet.create({
  dtRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  durRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  // .dur-val
  durVal: {
    fontFamily: FONT,
    fontSize: 15,
    fontWeight: '600',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  // .ev-note
  note: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.slate,
    marginTop: 8,
    lineHeight: 18,
  },
  // .day-chips / .day-chip（Web の予定フォームの曜日チップ）
  dayChips: { flexDirection: 'row', gap: 6, marginTop: 10 },
  dayChip: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: C.glassBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayChipOn: { backgroundColor: '#111827', borderColor: '#111827' },
  dayChipText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
  },
  err: { fontFamily: FONT, color: C.red, fontSize: 13, marginTop: 12 },
  // .ev-actions（区切り線なし）
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 14,
  },
  // .ev-copy
  copyPill: {
    backgroundColor: 'rgba(59,91,255,0.08)',
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  copyText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.blue,
  },
  // .edit-confirm（縦積み・中央）
  evConfirm: {
    flex: 1,
    flexDirection: 'column',
    alignItems: 'center',
    gap: 12,
  },
  evConfirmTxt: {
    fontFamily: FONT,
    fontSize: 13.5,
    fontWeight: '500',
    color: C.ink,
    textAlign: 'center',
  },
  // .edit-del-go
  delGoBtn: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.red,
    borderWidth: 1,
    borderColor: C.red,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: C.red,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 4,
  },
  delGoText: {
    fontFamily: FONT,
    fontSize: 13.5,
    fontWeight: '500',
    color: '#fff',
  },
  // .edit-cancel（Web では無装飾ボタン）
  cancelText: {
    fontFamily: FONT,
    fontSize: 13.5,
    fontWeight: '500',
    color: C.slate,
  },
});
