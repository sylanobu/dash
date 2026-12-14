import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  DashRecord,
  DashTask,
  taskLabel,
} from '../lib/api';
import { queuedMessage, runMutation } from '../lib/offlineQueue';
import { errorReason } from '../lib/errors';
import { C, FONT } from '../lib/theme';
import { DateField, Fld, Input, Popup, TimeField } from './fields';
import { SubjectChips } from './SubjectChips';
import { Btn } from './ui';

/** .edit-sep */
function Sep() {
  return <View style={styles.sep} />;
}

/** .edit-del: 赤系のピルボタン（幅いっぱい） */
export function DelButton({
  label,
  onPress,
  disabled,
  auto,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** .ev-actions 内の auto 幅版 */
  auto?: boolean;
}) {
  return (
    <Pressable
      style={[styles.delBtn, auto && styles.delBtnAuto, disabled && { opacity: 0.5 }]}
      onPress={onPress}
      disabled={disabled}
    >
      <Text style={styles.delBtnText}>{label}</Text>
    </Pressable>
  );
}

/**
 * 削除確認（Web 版 EditPopup の .edit-confirm）:
 * 中央テキスト + [やめる（chip）][削除する（赤ピル）] の横並び。
 */
export function DelConfirm({
  text,
  busy,
  onCancel,
  onGo,
}: {
  text: string;
  busy?: boolean;
  onCancel: () => void;
  onGo: () => void;
}) {
  return (
    <View style={styles.confirm}>
      <Text style={styles.confirmText}>{text}</Text>
      <View style={styles.confirmBtns}>
        <Pressable style={styles.chip} onPress={onCancel}>
          <Text style={styles.chipText}>やめる</Text>
        </Pressable>
        <Pressable
          style={[styles.delGo, busy && { opacity: 0.5 }]}
          onPress={onGo}
          disabled={busy}
        >
          <Text style={styles.delGoText}>削除する</Text>
        </Pressable>
      </View>
    </View>
  );
}

/* ---------- タスク編集（Web 版 EditPopup と同じ: 実施日変更＋削除） ---------- */
export function TaskEditPopup({
  task,
  today,
  onClose,
  onDone,
  onRequestMove,
  onRequestDelete,
}: {
  task: DashTask | null;
  today: string;
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Phase 7 楽観保存: 渡された場合は API を待たず即時反映する */
  onRequestMove?: (task: DashTask, date: string) => void;
  onRequestDelete?: (task: DashTask) => void;
}) {
  // 閉じるときも退場アニメーションが最後まで再生されるよう、
  // 最後に開いていたタスクを保持して Form を残す
  const [last, setLast] = useState<DashTask | null>(task);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (task) setLast(task);
  }, [task]);
  if (!last) return null;
  return (
    <TaskEditForm
      key={last.id}
      task={last}
      visible={!!task}
      today={today}
      onClose={onClose}
      onDone={onDone}
      onRequestMove={onRequestMove}
      onRequestDelete={onRequestDelete}
    />
  );
}

function TaskEditForm({
  task,
  visible,
  today,
  onClose,
  onDone,
  onRequestMove,
  onRequestDelete,
}: {
  task: DashTask;
  visible: boolean;
  today: string;
  onClose: () => void;
  onDone: (msg: string) => void;
  onRequestMove?: (task: DashTask, date: string) => void;
  onRequestDelete?: (task: DashTask) => void;
}) {
  const [date, setDate] = useState((task.date || today).slice(0, 10));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // 開くたびに初期状態へ（Web は開くたびにマウントし直す）
  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDate((task.date || today).slice(0, 10));
      setConfirm(false);
    }
  }, [visible, task, today]);
  const move = async () => {
    if (!date) return;
    if (onRequestMove) {
      // 描画優先: 即時反映して閉じる（API は呼び出し側が裏で実行）
      onRequestMove(task, date);
      return;
    }
    setBusy(true);
    try {
      const r = await runMutation(
        'taskSetDate',
        { id: task.id, date },
        'タスクの日付変更'
      );
      onDone(
        r.status === 'queued'
          ? queuedMessage(r.queuedReason)
          : `${date} に移しました`
      );
    } catch {
      onDone('移動に失敗しました');
    }
    setBusy(false);
  };
  const del = async () => {
    if (onRequestDelete) {
      onRequestDelete(task);
      return;
    }
    setBusy(true);
    try {
      const r = await runMutation('taskDelete', { id: task.id }, 'タスクの削除');
      onDone(
        r.status === 'queued'
          ? queuedMessage(r.queuedReason)
          : '削除しました'
      );
    } catch {
      onDone('削除に失敗しました');
    }
    setBusy(false);
  };
  return (
    <Popup visible={visible} title={taskLabel(task)} onClose={onClose} closeVariant="icon">
      <Fld label="実施日を変更" small>
        <DateField value={date} onChange={setDate} contextLabel={taskLabel(task)} />
      </Fld>
      <Btn
        label="この日に移す"
        variant="blue"
        disabled={busy}
        onPress={move}
        style={{ marginTop: 16 }}
      />
      <Sep />
      {confirm ? (
        <DelConfirm
          text="本当に削除しますか？"
          busy={busy}
          onCancel={() => setConfirm(false)}
          onGo={del}
        />
      ) : (
        <DelButton label="このタスクを削除" onPress={() => setConfirm(true)} />
      )}
    </Popup>
  );
}

/* ---------- 記録編集（Web 版 RecordEditPopup と同じ。削除は確認なしで即実行） ---------- */
export interface RecordSaveValues {
  name: string;
  /** "YYYY-MM-DDTHH:MM"（フォームの値そのまま） */
  start: string;
  end: string;
  memo: string;
  /** Phase 33: 記録の科目（"" = 未設定にクリア） */
  subject: string;
}

export function RecordEditPopup({
  record,
  onClose,
  onDone,
  onDelete,
  onRequestSave,
}: {
  record: DashRecord | null;
  onClose: () => void;
  onDone: (msg: string) => void;
  /** Web 版と同じく削除はこちらへ委譲（呼び出し側で楽観削除+元に戻すトースト） */
  onDelete?: (record: DashRecord) => void;
  /** Phase 7 楽観保存: 渡された場合は API を待たず即時反映する */
  onRequestSave?: (record: DashRecord, v: RecordSaveValues) => void;
}) {
  // TaskEditPopup と同じく、最後の記録を保持して退場アニメーションを残す
  const [last, setLast] = useState<DashRecord | null>(record);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (record) setLast(record);
  }, [record]);
  if (!last) return null;
  return (
    <RecordEditForm
      key={last.id}
      record={last}
      visible={!!record}
      onClose={onClose}
      onDone={onDone}
      onDelete={onDelete}
      onRequestSave={onRequestSave}
    />
  );
}

function RecordEditForm({
  record,
  visible,
  onClose,
  onDone,
  onDelete,
  onRequestSave,
}: {
  record: DashRecord;
  visible: boolean;
  onClose: () => void;
  onDone: (msg: string) => void;
  onDelete?: (record: DashRecord) => void;
  onRequestSave?: (record: DashRecord, v: RecordSaveValues) => void;
}) {
  const [name, setName] = useState(record.name || '');
  const [start, setStart] = useState(record.start ? record.start.slice(0, 16) : '');
  const [end, setEnd] = useState(record.end ? record.end.slice(0, 16) : '');
  const [memo, setMemo] = useState(record.memo || '');
  const [subject, setSubject] = useState(record.subject || '');
  const [busy, setBusy] = useState(false);
  // 開くたびに記録の値へ戻す（Web は開くたびにマウントし直す）
  useEffect(() => {
    if (visible) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setName(record.name || '');
      setStart(record.start ? record.start.slice(0, 16) : '');
      setEnd(record.end ? record.end.slice(0, 16) : '');
      setMemo(record.memo || '');
      setSubject(record.subject || '');
    }
  }, [visible, record]);
  const save = async () => {
    if (onRequestSave) {
      // 描画優先: 即時反映して閉じる（API は呼び出し側が裏で実行）
      onRequestSave(record, { name, start, end, memo, subject });
      return;
    }
    setBusy(true);
    try {
      const r = await runMutation(
        'recordUpdate',
        { id: record.id, name, start, end, memo, subject },
        '記録の編集'
      );
      onDone(
        r.status === 'queued'
          ? queuedMessage(r.queuedReason)
          : '記録を保存しました'
      );
    } catch (e) {
      onDone('保存に失敗しました' + errorReason(e));
    }
    setBusy(false);
  };
  const del = async () => {
    if (onDelete) {
      onDelete(record);
      return;
    }
    setBusy(true);
    try {
      const r = await runMutation(
        'recordDelete',
        { id: record.id },
        '記録の削除'
      );
      onDone(
        r.status === 'queued'
          ? queuedMessage(r.queuedReason)
          : '記録を削除しました'
      );
    } catch (e) {
      onDone('保存に失敗しました' + errorReason(e));
    }
    setBusy(false);
  };
  return (
    <Popup visible={visible} title="記録を編集" onClose={onClose} closeVariant="icon">
      <Fld label="名称">
        <Input value={name} onChangeText={setName} />
      </Fld>
      <Fld label="開始">
        <View style={styles.dtRow}>
          <DateField
            value={start.slice(0, 10)}
            onChange={(d) => d && setStart(d + start.slice(10))}
            contextLabel={record.name}
          />
          <TimeField
            value={start.slice(11, 16)}
            onChange={(t) => setStart(start.slice(0, 11) + t)}
            contextLabel={record.name}
          />
        </View>
      </Fld>
      <Fld label="終了">
        <View style={styles.dtRow}>
          <DateField
            value={end.slice(0, 10)}
            onChange={(d) => d && setEnd(d + end.slice(10))}
            contextLabel={record.name}
          />
          <TimeField
            value={end.slice(11, 16)}
            onChange={(t) => setEnd(end.slice(0, 11) + t)}
            contextLabel={record.name}
          />
        </View>
      </Fld>
      <Fld label="やったこと・進捗メモ">
        <Input
          value={memo}
          onChangeText={setMemo}
          placeholder="途中までしかできなかった、など"
          multiline
          style={{ minHeight: 44, textAlignVertical: 'top' }}
        />
      </Fld>
      <Fld label="科目">
        <SubjectChips value={subject} onChange={setSubject} />
      </Fld>
      <Btn
        label="保存する"
        variant="blue"
        disabled={busy}
        onPress={save}
        style={{ marginTop: 16 }}
      />
      <Sep />
      <DelButton label="この記録を削除" onPress={del} disabled={busy} />
    </Popup>
  );
}

const styles = StyleSheet.create({
  sep: {
    height: 1,
    backgroundColor: C.hair,
    marginTop: 18,
    marginBottom: 14,
  },
  delBtn: {
    width: '100%',
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: 'rgba(224,62,45,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(224,62,45,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  delBtnAuto: {
    width: 'auto',
    minHeight: 40,
    paddingHorizontal: 18,
    marginLeft: 'auto',
  },
  delBtnText: {
    fontFamily: FONT,
    color: C.red,
    fontWeight: '500',
    fontSize: 13.5,
  },
  confirm: { flexDirection: 'column', gap: 12 },
  confirmText: {
    fontFamily: FONT,
    fontSize: 13.5,
    fontWeight: '500',
    color: C.ink,
    textAlign: 'center',
  },
  confirmBtns: {
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
  },
  chip: {
    borderWidth: 1,
    borderColor: C.hair,
    backgroundColor: 'rgba(255,255,255,0.55)',
    minHeight: 44,
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: {
    fontFamily: FONT,
    color: C.slate,
    fontSize: 13,
    fontWeight: '600',
  },
  delGo: {
    minHeight: 44,
    paddingHorizontal: 20,
    borderWidth: 1,
    borderColor: C.red,
    borderRadius: 999,
    backgroundColor: C.red,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#E03E2D',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 4,
  },
  delGoText: {
    fontFamily: FONT,
    color: '#fff',
    fontWeight: '500',
    fontSize: 13.5,
  },
  dtRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
});
