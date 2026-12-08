// Phase 48 単体テスト: スナップショット v3 の純粋ロジック
// （実績分・期限超過・直近完了・教材別実績・表示設定フィルタ・終日重複除去）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = '/tmp/ws-test48';
fs.rmSync(outDir, { recursive: true, force: true });
try {
  execFileSync(
    path.join(root, 'node_modules/.bin/tsc'),
    [
      path.join(root, 'src/lib/widgetSnapshot.ts'),
      path.join(root, 'src/lib/date.ts'),
      path.join(root, 'src/lib/lifeBlocks.ts'),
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
  // 型エラーがあっても出力は生成される
}
const require = createRequire(import.meta.url);
const out = path.join(outDir, 'widgetSnapshot.js');
if (!fs.existsSync(out)) {
  console.error(`コンパイル出力がありません: ${out}`);
  process.exit(1);
}
const { buildWidgetSnapshot, buildEventsForDay, addDaysYmd } = require(out);

let failures = 0;
function check(name, cond) {
  if (cond) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name}`);
  }
}

const data = {
  today: '2026-12-09',
  todayTasks: [
    { id: 't1', title: '場合の数 1-5', done: true, date: '2026-12-09', materialId: 'm1', material: '青チャートIA', subject: '数学', est: 30 },
    { id: 't2', title: 'THEME 25', done: false, date: '2026-12-09', materialId: 'm2', material: '解釈ポラリス1', subject: '英語', est: 20 },
    { id: 't3', title: 'II', done: false, date: '2026-12-07', materialId: 'm3', material: '古文常識', subject: '国語', est: 15 },
    { id: 't4', title: '901-1050', done: false, date: null, materialId: 'm4', material: 'LEAP', subject: '英語', est: 25 },
  ],
  todayRecords: [
    { id: 'r1', name: '場合の数 1-5', start: '2026-12-09T08:00:00+09:00', end: '2026-12-09T08:28:00+09:00', materialId: 'm1', material: '青チャートIA', subject: '数学', memo: '' },
    { id: 'r2', name: 'THEME 24', start: '2026-12-09T09:00:00+09:00', end: '2026-12-09T09:22:00+09:00', materialId: 'm2', material: '解釈ポラリス1', subject: '英語', memo: '' },
    { id: 'r3', name: 'THEME 25', start: '2026-12-09T10:00:00+09:00', end: null, materialId: 'm2', material: '解釈ポラリス1', subject: '英語', memo: '' },
  ],
  kadai: [],
  openRecord: null,
  streak: 0,
  weekMinutes: 0,
  materials: [],
  taskOptions: [],
  rangeFrom: '',
  rangeTo: '',
};

const snap = buildWidgetSnapshot(data, null, 1000, [], null, undefined, [], []);
check('version 3', snap.version === 3);
check('actualMinutesToday = 50 (28+22, 計測中は含めない)', snap.actualMinutesToday === 50);
check('hasActualMinutes', snap.hasActualMinutes === true);
check('doneCount = 1', snap.doneCount === 1);
check('remainingCount = 3', snap.remainingCount === 3);
const t3 = snap.tasks.find((t) => t.id === 't3');
check('期限超過フラグ (12/7 の未完了)', t3.overdue === true);
const t2 = snap.tasks.find((t) => t.id === 't2');
check('今日のタスクは超過でない', t2.overdue === false);
const t4 = snap.tasks.find((t) => t.id === 't4');
check('日付なしは超過でない', t4.overdue === false);
const t1 = snap.tasks.find((t) => t.id === 't1');
check('タスク別実績 28分', t1.elapsedMinutes === 28);
check('直近完了に t1 が入る', snap.recentCompleted.length === 1 && snap.recentCompleted[0].id === 't1');
check('直近完了の実績 28分', snap.recentCompleted[0].elapsedMinutes === 28);
check('教材別実績の先頭は青チャートIA 28分', snap.materialActuals[0].material === '青チャートIA' && snap.materialActuals[0].minutes === 28);

const emptySnap = buildWidgetSnapshot(null, null, 1000);
check('データなしでは実績を読めていない', emptySnap.hasActualMinutes === false && emptySnap.actualMinutesToday === 0);

// 予定: 表示設定フィルタ＋終日重複除去＋計画除外
function ev(title, calendar, start, end, allDay = false) {
  return {
    href: `h-${title}-${calendar}`, uid: 'u', title, calendar, color: '', allDay,
    recurring: false, start, end, recId: null, calendarHref: '', location: '', url: '', notes: '', alarmMin: null, rrule: null,
  };
}
const events = [
  ev('書道展', '学校', '2026-12-09', '2026-12-10', true),
  ev('書道展', 'ファミリー', '2026-12-09', '2026-12-10', true),
  ev('光昭サッカー', '共有', '2026-12-09T16:30:00+09:00', '2026-12-09T17:30:00+09:00'),
  ev('睡眠', '計画', '2026-12-09T00:00:00+09:00', '2026-12-09T06:30:00+09:00'),
  ev('東進 飛翔', '東進', '2026-12-09T19:30:00+09:00', '2026-12-09T21:00:00+09:00'),
  ev('明日の予定', '学校', '2026-12-10T08:30:00+09:00', '2026-12-10T09:30:00+09:00'),
];
const todayEvents = buildEventsForDay(events, '2026-12-09', ['共有']);
check('終日の重複が1件になる', todayEvents.filter((e) => e.title === '書道展').length === 1);
check('非表示カレンダーの予定が漏れない', !todayEvents.some((e) => e.title === '光昭サッカー'));
check('計画（生活ブロック）は除外', !todayEvents.some((e) => e.title === '睡眠'));
check('今日の予定は終日＋東進の2件', todayEvents.length === 2);
check('終日が先頭', todayEvents[0].allDay === true);
const tomorrowEvents = buildEventsForDay(events, '2026-12-10', ['共有']);
check('明日の予定が取れる', tomorrowEvents.length === 1 && tomorrowEvents[0].title === '明日の予定');
check('addDaysYmd 月跨ぎ', addDaysYmd('2026-12-31', 1) === '2027-01-01');
check('addDaysYmd +2', addDaysYmd('2026-12-09', 2) === '2026-12-11');
// 生活予定トグル ON のときは計画も含める（既定 OFF は上の除外チェック）
const withLife = buildEventsForDay(events, '2026-12-09', ['共有'], true);
check('生活予定ONで計画が含まれる', withLife.some((e) => e.title === '睡眠'));
check('生活予定ONでも非表示は漏れない', !withLife.some((e) => e.title === '光昭サッカー'));

if (failures > 0) {
  console.error(`${failures} 件失敗`);
  process.exit(1);
}
console.log('ALL PASS');
