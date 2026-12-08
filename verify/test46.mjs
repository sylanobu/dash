// Phase 46 単体テスト: スナップショット v2、保留アクション、締切
// リマインダー、タイマーセッション、BG 差分検知の純粋ロジック。
// esbuild 相当の tsc で対象モジュールを束ねて実行する。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = '/tmp/ws-test46';
fs.rmSync(outDir, { recursive: true, force: true });
try {
  execFileSync(
    path.join(root, 'node_modules/.bin/tsc'),
    [
      path.join(root, 'src/lib/widgetSnapshot.ts'),
      path.join(root, 'src/lib/widgetQueue.ts'),
      path.join(root, 'src/lib/date.ts'),
      path.join(root, 'src/lib/deadlineNotifyPlan.ts'),
      path.join(root, 'src/lib/timerSessionPlan.ts'),
      path.join(root, 'src/lib/bgDiffPlan.ts'),
      '--ignoreConfig',
      '--outDir',
      outDir,
      '--module',
      'commonjs',
      '--target',
      'es2022',
      '--moduleResolution',
      'bundler',
      '--ignoreDeprecations',
      '6.0',
      '--skipLibCheck',
    ],
    { stdio: 'inherit' }
  );
} catch {
  // 型エラーがあっても出力は生成される（api.ts 経由の無関係な型不足など）
}
const require = createRequire(import.meta.url);
const snapOut = path.join(outDir, 'widgetSnapshot.js');
const queueOut = path.join(outDir, 'widgetQueue.js');
const dateOut = path.join(outDir, 'date.js');
const deadlineOut = path.join(outDir, 'deadlineNotifyPlan.js');
const timerSessionOut = path.join(outDir, 'timerSessionPlan.js');
const bgDiffOut = path.join(outDir, 'bgDiffPlan.js');
for (const f of [snapOut, queueOut, dateOut, deadlineOut, timerSessionOut, bgDiffOut]) {
  if (!fs.existsSync(f)) {
    console.error(`コンパイル出力がありません: ${f}`);
    process.exit(1);
  }
}
const {
  buildWidgetSnapshot,
  taskIdForRecord,
  buildEventsForWidget,
  timerSnapFromSession,
  normalizeExamCountdown,
} = require(snapOut);
const { parsePendingActions, planFlush, planFlushDetailed } = require(queueOut);
const { isoJstFromEpochMs } = require(dateOut);
const { deadlineNotificationPlan, jstSevenAmMs } = require(deadlineOut);
const {
  newTimerSession,
  timerElapsedMs,
  pauseTimerSession,
  resumeTimerSession,
  sessionFromOpenRecord,
  recordFromSession,
} = require(timerSessionOut);
const { bgDiffNotifications } = require(bgDiffOut);

let failures = 0;
const assert = (name, cond, extra = '') => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const task = (id, title, est, done, materialId = null, material = '', subject = '') => ({
  id,
  title,
  done,
  due: null,
  date: '2026-12-08',
  subject,
  material,
  materialId,
  parentId: null,
  est,
  created: '',
  hasChildren: false,
});

const data = {
  today: '2026-12-08',
  todayTasks: [
    task('t1', '青チャート 場合の数 1-5', 30, true, 'm1', '青チャートIA', '数学'),
    task('t2', '解釈ポラリス THEME 25', 20, false, 'm2', '解釈ポラリス1', '英語'),
    task('t3', 'LEAP 901-1050', null, false),
  ],
  kadai: [],
  openRecord: null,
  todayRecords: [],
  streak: 0,
  weekMinutes: 0,
  materials: [],
  taskOptions: [],
  rangeFrom: '',
  rangeTo: '',
};

// スナップショット v2: タスクの識別情報が乗る
const snap = buildWidgetSnapshot(data, null, 1000);
assert('version=3 (Phase 48)', snap.version === 3);
assert('task id が乗る', snap.tasks[1].id === 't2');
assert('task materialId が乗る', snap.tasks[1].materialId === 'm2');
assert('task material が乗る', snap.tasks[1].material === '解釈ポラリス1');
assert('task subject が乗る', snap.tasks[1].subject === '英語');
assert('materialId null は null', snap.tasks[2].materialId === null);
assert('件数ロジック不変', snap.remainingCount === 2 && snap.remainingMinutes === 20);

// タイマー: recordId と taskId の対応付け
const rec = {
  id: 'r9',
  name: '解釈ポラリス THEME 25',
  start: '2026-12-08T19:30:00+09:00',
  end: null,
  memo: '',
  materialId: 'm2',
  material: '解釈ポラリス1',
  subject: '英語',
};
assert('taskIdForRecord が一致タスクを引く', taskIdForRecord(data, rec) === 't2');
const snapRun = buildWidgetSnapshot(data, rec, 2000);
assert('timer recordId が乗る', snapRun.timer.recordId === 'r9');
assert('timer taskId が乗る', snapRun.timer.taskId === 't2');
const freeRec = { ...rec, id: 'r10', name: '自由学習', materialId: null, material: '' };
assert('フリー開始は taskId なし', taskIdForRecord(data, freeRec) === undefined);
const snapFree = buildWidgetSnapshot(data, freeRec, 3000);
assert('フリー開始 timer に taskId キーなし', !('taskId' in snapFree.timer));
assert('フリー開始でも recordId は乗る', snapFree.timer.recordId === 'r10');
const wrongMat = { ...rec, materialId: 'mX' };
assert('materialId 不一致は対応付けない', taskIdForRecord(data, wrongMat) === undefined);

// isoJstFromEpochMs
assert(
  'epoch→JST ISO',
  isoJstFromEpochMs(Date.parse('2026-12-08T19:30:05+09:00')) ===
    '2026-12-08T19:30:05+09:00',
  isoJstFromEpochMs(Date.parse('2026-12-08T19:30:05+09:00'))
);
assert(
  'UTC 0時は JST 9時',
  isoJstFromEpochMs(Date.UTC(2026, 0, 1, 0, 0, 0)) === '2026-01-01T09:00:00+09:00'
);

// 保留アクションの解析
assert('null は空', parsePendingActions(null).length === 0);
assert('壊れた JSON は空', parsePendingActions('{oops').length === 0);
assert('配列でなければ空', parsePendingActions('{"a":1}').length === 0);
const raw = JSON.stringify([
  { actionId: 'a2', kind: 'timerStart', name: '解釈ポラリス THEME 25', materialId: 'm2', material: '解釈ポラリス1', tempId: 'temp-w100', startedAtEpochMs: 100000, createdAtEpochMs: 200 },
  { actionId: 'a1', kind: 'toggle', taskId: 't2', done: true, createdAtEpochMs: 100 },
  { actionId: 'bad', kind: 'explode', createdAtEpochMs: 50 },
  { kind: 'toggle', createdAtEpochMs: 60 },
  { actionId: 'a3', kind: 'timerStop', recordId: 'temp-w100', stoppedAtEpochMs: 300000, createdAtEpochMs: 300 },
]);
const actions = parsePendingActions(raw);
assert('不正要素を除く', actions.length === 3, String(actions.length));
assert('createdAt 順に並ぶ', actions.map((a) => a.actionId).join(',') === 'a1,a2,a3');

// 送信計画
const ops = planFlush(actions);
assert('計画は3件', ops.length === 3);
assert('toggle 計画', ops[0].kind === 'toggle' && ops[0].payload.id === 't2' && ops[0].payload.done === true);
assert('recordStart 計画', ops[1].kind === 'recordStart' && ops[1].payload.tempId === 'temp-w100');
assert(
  'recordStart の startedAt は実時刻 ISO',
  ops[1].payload.startedAt === isoJstFromEpochMs(100000),
  String(ops[1].payload.startedAt)
);
assert('recordStart の subject は空（教材継承）', ops[1].payload.subject === '');
assert('recordStart の materialId', ops[1].payload.materialId === 'm2');
assert('recordStop は一時 ID のまま渡す（idMap 解決）', ops[2].kind === 'recordStop' && ops[2].payload.id === 'temp-w100');
assert(
  'recordStop の stoppedAt は実時刻 ISO',
  ops[2].payload.stoppedAt === isoJstFromEpochMs(300000)
);
assert('順序が保たれる', ops.map((o) => o.actionId).join(',') === 'a1,a2,a3');

// 欠けたフィールドのアクションは計画から落ちる
const incomplete = planFlush([
  { actionId: 'x1', kind: 'toggle', createdAtEpochMs: 1 },
  { actionId: 'x2', kind: 'timerStart', name: 'n', createdAtEpochMs: 2 },
  { actionId: 'x3', kind: 'timerStop', createdAtEpochMs: 3 },
]);
assert('不完全なアクションは落ちる', incomplete.length === 0);

// JSON 往復（Swift Codable が書く形: 任意項目は欠落）
const swiftLike = JSON.stringify([
  { actionId: 's1', kind: 'timerStart', taskId: 't2', name: '解釈ポラリス THEME 25', materialId: 'm2', material: '解釈ポラリス1', subject: '英語', tempId: 'temp-w123', startedAtEpochMs: 1765189800000, createdAtEpochMs: 1765189800000 },
]);
const sops = planFlush(parsePendingActions(swiftLike));
assert('Swift 形の JSON を読める', sops.length === 1 && sops[0].payload.name === '解釈ポラリス THEME 25');

// 今日の予定（生活ブロック除外・重なり・並び・上限）
const ev = (title, start, end, calendar = '学校', allDay = false, location = '') => ({
  href: `h-${title}`,
  uid: title,
  title,
  calendar,
  color: '',
  allDay,
  recurring: false,
  start,
  end,
  recId: null,
  calendarHref: '',
  location,
  url: '',
  notes: '',
  alarmMin: null,
  rrule: null,
});
const evs = buildEventsForWidget(
  [
    ev('睡眠', '2026-12-08T00:00:00+09:00', '2026-12-08T06:30:00+09:00', '計画'),
    ev('書道展搬入', '2026-12-08T10:15:00+09:00', '2026-12-08T13:00:00+09:00', '学校', false, '横浜市民ギャラリー'),
    ev('終日行事', '2026-12-08', '2026-12-09', '学校', true),
    ev('前日の予定', '2026-12-07T20:00:00+09:00', '2026-12-07T21:00:00+09:00'),
    ev('翌日の予定', '2026-12-09T09:00:00+09:00', '2026-12-09T10:00:00+09:00'),
    ev('日跨ぎ', '2026-12-07T23:00:00+09:00', '2026-12-08T01:00:00+09:00'),
    ev('壊れた開始', 'x', '2026-12-08T10:00:00+09:00'),
  ],
  '2026-12-08'
);
assert('生活ブロック（計画）を除く', !evs.some((e) => e.title === '睡眠'));
assert('前日・翌日・壊れた予定を除く', evs.length === 3, String(evs.length));
assert('終日が先頭', evs[0].title === '終日行事' && evs[0].allDay === true);
assert('終日の日付形式を ISO 化', evs[0].startISO === '2026-12-08T00:00:00+09:00');
assert('開始順に並ぶ', evs[1].title === '日跨ぎ' && evs[2].title === '書道展搬入');
assert('場所が乗る', evs[2].location === '横浜市民ギャラリー');
assert('場所なしはキーなし', !('location' in evs[1]));
assert('カレンダー名が乗る', evs[2].calendarName === '学校');
const manyEvs = buildEventsForWidget(
  Array.from({ length: 20 }, (_, i) =>
    ev(`予定${i}`, `2026-12-08T${String(i).padStart(2, '0')}:00:00+09:00`, `2026-12-08T${String(i).padStart(2, '0')}:30:00+09:00`)
  ),
  '2026-12-08'
);
assert('予定は16件上限 (Phase 48)', manyEvs.length === 16, String(manyEvs.length));
const snapEv = buildWidgetSnapshot(data, null, 4000, evs);
assert('スナップショットに events が乗る', snapEv.events.length === 3);
assert('events 省略時は空', buildWidgetSnapshot(data, null, 5000).events.length === 0);

// 試験カウントダウン
assert('試験カウントダウン既定', snap.examName === '共テ体験受験' && snap.examDateISO === '2027-01-17');
const snapExam = buildWidgetSnapshot(data, null, 6000, [], null, { name: ' 共テ本番 ', date: '2028-01-15' });
assert('試験カウントダウン設定が乗る', snapExam.examName === '共テ本番' && snapExam.examDateISO === '2028-01-15');
assert('試験日不正は既定へ戻る', normalizeExamCountdown({ name: '', date: '2028-13-40' }).date === '2027-01-17');
assert('試験名空は既定へ戻る', normalizeExamCountdown({ name: '  ', date: '2028-01-15' }).name === '共テ体験受験');

// 締切リマインダー: 前日7:00・明日期限の即時通知・14日境界・完了除外
const deadlineTask = (id, title, due, done = false) => ({ id, title, due, done });
const beforeSeven = Date.parse('2026-12-08T06:59:00+09:00');
const deadlinePlan = deadlineNotificationPlan(
  [
    deadlineTask('d1', '数学プリント', '2026-12-09'),
    deadlineTask('d1', '重複は除く', '2026-12-09'),
    deadlineTask('d2', '完了済み', '2026-12-09', true),
    deadlineTask('d3', '今日締切は対象外', '2026-12-08'),
    deadlineTask('d4', '14日後', '2026-12-22'),
    deadlineTask('d5', '15日後は対象外', '2026-12-23'),
  ],
  beforeSeven
);
assert('締切通知は締切日ごとに2件', deadlinePlan.length === 2, String(deadlinePlan.length));
assert('明日期限は前日7:00', deadlinePlan[0].fireAt === jstSevenAmMs('2026-12-08'));
assert('締切通知 identifier', deadlinePlan[0].identifier === 'dash-deadline-2026-12-09');
assert('締切通知タイトル', deadlinePlan[0].title === '明日が締切です');
assert('締切通知は重複タスクを除く', deadlinePlan[0].taskIds.join(',') === 'd1');
assert('14日後の締切は13日後の7:00', deadlinePlan[1].fireAt === jstSevenAmMs('2026-12-21'));
const afterSeven = Date.parse('2026-12-08T08:00:00+09:00');
const immediatePlan = deadlineNotificationPlan(
  [deadlineTask('d1', '数学プリント', '2026-12-09')],
  afterSeven
);
assert('前日7:00を過ぎた明日期限は60秒後', immediatePlan[0].fireAt === afterSeven + 60000);
const cappedPlan = deadlineNotificationPlan(
  [
    deadlineTask('c1', 'あ'.repeat(80), '2026-12-09'),
    deadlineTask('c2', 'い'.repeat(20), '2026-12-09'),
  ],
  beforeSeven
);
assert('締切通知本文はほかN件で切り上げる', cappedPlan[0].body.endsWith('、ほか1件'), cappedPlan[0].body);

// タイマーセッション: 一時停止・再開・開いた記録の採用
const sessionStart = Date.parse('2026-12-08T19:00:00+09:00');
const runningSession = newTimerSession(
  {
    name: '解釈ポラリス THEME 25',
    materialId: 'm2',
    material: '解釈ポラリス1',
    subject: '',
    taskId: 't2',
  },
  'temp-1',
  sessionStart
);
assert('計測中経過は区間開始から進む', timerElapsedMs(runningSession, sessionStart + 600000) === 600000);
const pausedSession = pauseTimerSession(runningSession, sessionStart + 600000);
assert('一時停止で区間を合計へ畳む', pausedSession.state === 'paused' && pausedSession.accumulatedMs === 600000);
assert('一時停止中の経過は凍結', timerElapsedMs(pausedSession, sessionStart + 3600000) === 600000);
const resumedSession = resumeTimerSession(pausedSession, 'temp-2', sessionStart + 1200000);
assert('再開は新しい区間を開始', resumedSession.state === 'running' && resumedSession.segmentStartedAtMs === sessionStart + 1200000);
assert('再開後経過は累計へ加算', timerElapsedMs(resumedSession, sessionStart + 1500000) === 900000);
assert('再開区間の記録表示', recordFromSession(resumedSession).id === 'temp-2' && recordFromSession(resumedSession).start === isoJstFromEpochMs(sessionStart + 1200000));
const adoptedResume = sessionFromOpenRecord(
  pausedSession,
  { ...rec, id: 'r-resume', start: isoJstFromEpochMs(sessionStart + 1200000) },
  sessionStart + 1500000
);
assert('一時停止後の開いた記録を再開区間として採用', adoptedResume.state === 'running' && adoptedResume.recordId === 'r-resume' && adoptedResume.accumulatedMs === 600000);
const closedSegment = sessionFromOpenRecord(
  pausedSession,
  { ...rec, id: 'r-closed', start: isoJstFromEpochMs(sessionStart + 300000) },
  sessionStart + 1500000
);
assert('一時停止前の区間は再開として採用しない', closedSegment.accumulatedMs === 0 && closedSegment.recordId === 'r-closed');
const adoptedRunning = sessionFromOpenRecord(
  resumedSession,
  { ...rec, id: 'r-real', start: isoJstFromEpochMs(sessionStart + 1200000) },
  sessionStart + 1500000
);
assert('計測中セッションは実IDへ差し替わる', adoptedRunning.recordId === 'r-real' && adoptedRunning.accumulatedMs === 600000);
const pausedSnap = timerSnapFromSession(pausedSession);
assert('一時停止スナップショット', pausedSnap.state === 'paused' && pausedSnap.accumulatedMs === 600000 && pausedSnap.pausedAtEpochMs === sessionStart + 600000 && pausedSnap.taskId === 't2');
const snapPaused = buildWidgetSnapshot(data, null, sessionStart + 700000, [], pausedSession);
assert('セッション優先で一時停止がスナップショットへ乗る', snapPaused.timer.state === 'paused' && snapPaused.timer.recordId === 'temp-1');

// 保留アクション: 一時停止・再開・一時停止中終了・課題追加
const segmentActions = parsePendingActions(JSON.stringify([
  { actionId: 'p2', kind: 'timerResume', taskId: 't2', name: '解釈ポラリス THEME 25', materialId: 'm2', material: '解釈ポラリス1', subject: '英語', tempId: 'temp-w2', startedAtEpochMs: sessionStart + 1200000, accumulatedMs: 600000, createdAtEpochMs: 2 },
  { actionId: 'p1', kind: 'timerPause', taskId: 't2', recordId: 'temp-w1', stoppedAtEpochMs: sessionStart + 600000, pausedAtEpochMs: sessionStart + 600000, accumulatedMs: 600000, createdAtEpochMs: 1 },
  { actionId: 'p3', kind: 'timerStop', taskId: 't2', recordId: 'temp-w2', paused: true, stoppedAtEpochMs: sessionStart + 1800000, createdAtEpochMs: 3 },
  { actionId: 'p4', kind: 'addTask', title: '  数学プリント  ', dueDate: '2026-12-10', estMinutes: 25.4, createdAtEpochMs: 4 },
  { actionId: 'p5', kind: 'addTask', title: '   ', createdAtEpochMs: 5 },
]));
const segmentPlan = planFlushDetailed(segmentActions);
assert('区間アクションの送信順', segmentPlan.ops.map((o) => o.actionId).join(',') === 'p1,p2,p4');
assert('一時停止は recordStop', segmentPlan.ops[0].kind === 'recordStop' && segmentPlan.ops[0].payload.id === 'temp-w1');
assert('一時停止の終了時刻は実時刻', segmentPlan.ops[0].payload.stoppedAt === isoJstFromEpochMs(sessionStart + 600000));
assert('再開は recordStart', segmentPlan.ops[1].kind === 'recordStart' && segmentPlan.ops[1].payload.tempId === 'temp-w2');
assert('再開の開始時刻は実時刻', segmentPlan.ops[1].payload.startedAt === isoJstFromEpochMs(sessionStart + 1200000));
assert('再開の科目は教材継承', segmentPlan.ops[1].payload.subject === '');
assert('一時停止中終了は送信なしで処理済み', segmentPlan.handledActionIds.includes('p3') && !segmentPlan.ops.some((o) => o.actionId === 'p3'));
assert('課題追加は kadaiAdd', segmentPlan.ops[2].kind === 'kadaiAdd' && segmentPlan.ops[2].payload.title === '数学プリント');
assert('課題追加の期限と目安', segmentPlan.ops[2].payload.due === '2026-12-10' && segmentPlan.ops[2].payload.est === '25' && segmentPlan.ops[2].payload.date === '');
assert('不完全な課題追加も処理済みとして落ちる', segmentPlan.handledActionIds.includes('p5') && !segmentPlan.ops.some((o) => o.actionId === 'p5'));

// BG 差分検知: 基準化・お知らせ・明日期限優先・追加まとめ・予定変更
const bgNow = Date.parse('2026-12-08T09:00:00+09:00');
const bgTask = (id, title, due = null, done = false) => ({ id, title, due, done });
const bgEvent = (id, title, start, end, allDay = false) => ({ id, title, start, end, allDay, calendarName: '学校' });
const bgLast = {
  date: '2026-12-08',
  notices: [{ id: 'n1', title: '既読', body: '既読本文' }],
  todayTasks: [bgTask('t1', '既存タスク', '2026-12-10')],
  todayEvents: [bgEvent('e1', '授業', '2026-12-08T10:00:00+09:00', '2026-12-08T11:00:00+09:00')],
};
assert('BG 初回は基準保存のみ', bgDiffNotifications(null, bgLast, bgNow).length === 0);
const bgDigest = {
  date: '2026-12-08',
  notices: [
    { id: 'n1', title: '既読', body: '既読本文' },
    { id: 'n2', title: '銀ペンからのお知らせ', body: '模試結果が出ました' },
  ],
  todayTasks: [
    bgTask('t1', '既存タスク', '2026-12-09'),
    bgTask('t2', '明日期限の新規課題', '2026-12-09'),
    bgTask('t3', '追加1'),
    bgTask('t4', '追加2'),
    bgTask('t5', '追加3'),
    bgTask('t6', '追加4'),
    bgTask('t7', '完了済み新規', null, true),
  ],
  todayEvents: [
    bgEvent('e1', '授業', '2026-12-08T10:30:00+09:00', '2026-12-08T11:30:00+09:00'),
    bgEvent('e2', '終了済み', '2026-12-08T07:00:00+09:00', '2026-12-08T08:00:00+09:00'),
    bgEvent('e3', '終日行事', '2026-12-08T00:00:00+09:00', '2026-12-09T00:00:00+09:00', true),
  ],
};
const bgNotes = bgDiffNotifications(bgLast, bgDigest, bgNow);
assert('BG お知らせは未読だけ', bgNotes.filter((n) => n.kind === 'notice').length === 1 && bgNotes[0].dedupeKey === 'notice:n2');
assert('BG 明日期限は新規追加より優先', bgNotes.filter((n) => n.kind === 'dueTomorrow').length === 2 && !bgNotes.some((n) => n.body === '明日期限の新規課題' && n.kind === 'taskAdded'));
const addedNote = bgNotes.find((n) => n.kind === 'taskAdded');
assert('BG タスク追加3件以上は1件にまとめる', !!addedNote && addedNote.body.endsWith('、ほか1件'), addedNote?.body || '');
assert('BG 完了済み新規タスクは通知しない', !bgNotes.some((n) => n.body.includes('完了済み新規')));
assert('BG 予定変更と終日追加', bgNotes.filter((n) => n.kind === 'eventChanged').length === 2 && bgNotes.some((n) => n.body === '終日行事（終日）'));
assert('BG 終了済み予定は通知しない', !bgNotes.some((n) => n.body.includes('終了済み')));
const rolloverNotes = bgDiffNotifications(bgLast, {
  date: '2026-12-09',
  notices: [{ id: 'n3', title: '日跨ぎのお知らせ', body: '本文' }],
  todayTasks: [bgTask('t9', '翌日の新規タスク')],
  todayEvents: [bgEvent('e9', '翌日の予定', '2026-12-09T10:00:00+09:00', '2026-12-09T11:00:00+09:00')],
}, Date.parse('2026-12-09T09:00:00+09:00'));
assert('BG 日付変更時はお知らせだけ通知', rolloverNotes.length === 1 && rolloverNotes[0].kind === 'notice');
const groupedEvents = bgDiffNotifications(
  { date: '2026-12-08', notices: [], todayTasks: [], todayEvents: [] },
  {
    date: '2026-12-08',
    notices: [],
    todayTasks: [],
    todayEvents: [1, 2, 3, 4].map((i) => bgEvent(`g${i}`, `予定${i}`, `2026-12-08T1${i}:00:00+09:00`, `2026-12-08T1${i}:30:00+09:00`)),
  },
  bgNow
);
assert('BG 予定変更3件以上は1件にまとめる', groupedEvents.length === 1 && groupedEvents[0].body.endsWith('、ほか1件'), groupedEvents[0]?.body || '');

fs.rmSync(outDir, { recursive: true, force: true });
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
