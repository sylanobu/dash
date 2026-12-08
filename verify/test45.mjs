// Phase 45 単体テスト: widgetSnapshot の純粋ロジック
// （スナップショット生成・タイマー状態・古さ判定・目安時間表示）。
// esbuild で src/lib/widgetSnapshot.ts を束ねて実行する。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = '/tmp/ws-test45';
fs.rmSync(outDir, { recursive: true, force: true });
try {
  execFileSync(
    path.join(root, 'node_modules/.bin/tsc'),
    [
      path.join(root, 'src/lib/widgetSnapshot.ts'),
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
const out = path.join(outDir, 'widgetSnapshot.js');
if (!fs.existsSync(out)) {
  console.error('コンパイル出力がありません');
  process.exit(1);
}
const require = createRequire(import.meta.url);
const { buildWidgetSnapshot, timerSnapFromRecord, isSnapshotStale, formatMinutesJa } =
  require(out);

let failures = 0;
const assert = (name, cond, extra = '') => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const task = (title, est, done) => ({
  id: title,
  title,
  done,
  due: null,
  date: '2026-12-08',
  subject: '',
  material: '',
  materialId: null,
  parentId: null,
  est,
  created: '',
  hasChildren: false,
});

const data = {
  today: '2026-12-08',
  todayTasks: [
    task('青チャート 場合の数 1-5', 30, true),
    task('解釈ポラリス THEME 25', 20, false),
    task('LEAP 901-1050', null, false),
    task('河野塾 文化の始まり', 90, false),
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

const snap = buildWidgetSnapshot(data, null, 1000);
assert('date は data.today', snap.date === '2026-12-08');
assert('remainingCount=3', snap.remainingCount === 3, String(snap.remainingCount));
assert('remainingMinutes=110', snap.remainingMinutes === 110, String(snap.remainingMinutes));
assert('totalMinutes=140', snap.totalMinutes === 140, String(snap.totalMinutes));
assert('doneMinutes=30', snap.doneMinutes === 30, String(snap.doneMinutes));
assert('est null は 0', snap.tasks[2].est === 0);
assert('timer idle', snap.timer.state === 'idle');
assert('version=3 (Phase 48)', snap.version === 3);

// タイマー計測中
const rec = {
  id: 'r1',
  name: '青チャート 場合の数 1-5',
  start: '2026-12-08T19:30:00+09:00',
  end: null,
  memo: '',
  materialId: null,
  material: '青チャートIA',
  subject: '数学',
};
const t = timerSnapFromRecord(rec);
assert('timer running', t.state === 'running');
assert('materialName は教材名', t.materialName === '青チャートIA');
assert(
  'startEpochMs',
  t.startEpochMs === Date.parse('2026-12-08T19:30:00+09:00'),
  String(t.startEpochMs)
);
const recNoMat = { ...rec, material: '' };
assert('material 空なら記録名', timerSnapFromRecord(recNoMat).materialName === rec.name);
assert('start null は idle', timerSnapFromRecord({ ...rec, start: null }).state === 'idle');
assert('壊れた start は idle', timerSnapFromRecord({ ...rec, start: 'x' }).state === 'idle');
assert('rec null は idle', timerSnapFromRecord(null).state === 'idle');

// data null
const empty = buildWidgetSnapshot(null, null, 2000);
assert('data null で件数0', empty.remainingCount === 0 && empty.tasks.length === 0);
assert('data null で日付は今日JST', /^\d{4}-\d{2}-\d{2}$/.test(empty.date), empty.date);

// 30件上限
const many = {
  ...data,
  todayTasks: Array.from({ length: 40 }, (_, i) => task(`t${i}`, 10, false)),
};
const manySnap = buildWidgetSnapshot(many, null, 3000);
assert('tasks は30件上限', manySnap.tasks.length === 30, String(manySnap.tasks.length));
assert('上限後も件数は30', manySnap.remainingCount === 30);

// 古さ判定
assert('同日は古くない', !isSnapshotStale('2026-12-08', '2026-12-08'));
assert('前日は古い', isSnapshotStale('2026-12-07', '2026-12-08'));
assert('翌日も古い扱い', isSnapshotStale('2026-12-09', '2026-12-08'));

// 目安時間表示（Swift 側と同一規則）
assert('0分', formatMinutesJa(0) === '0分');
assert('45分', formatMinutesJa(45) === '45分');
assert('60分→1時間', formatMinutesJa(60) === '1時間');
assert('90分→1時間30分', formatMinutesJa(90) === '1時間30分');
assert('150分→2時間30分', formatMinutesJa(150) === '2時間30分');

// JSON 直列化（Swift Codable が読める形: キーと型）
const parsed = JSON.parse(JSON.stringify(snap));
assert('JSON 往復で timer.state', parsed.timer.state === 'idle');
assert('JSON 往復で tasks[0].done', parsed.tasks[0].done === true);

fs.rmSync(out, { force: true });
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
