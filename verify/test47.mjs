// Phase 47 単体テスト: 読み取りキャッシュの純粋ロジック
// （封筒解析・妥当性判定・フォールバック判定・案内文）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = '/tmp/ws-test47';
fs.rmSync(outDir, { recursive: true, force: true });
try {
  execFileSync(
    path.join(root, 'node_modules/.bin/tsc'),
    [
      path.join(root, 'src/lib/dataCachePlan.ts'),
      path.join(root, 'src/lib/date.ts'),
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
const planOut = path.join(outDir, 'dataCachePlan.js');
if (!fs.existsSync(planOut)) {
  console.error(`コンパイル出力がありません: ${planOut}`);
  process.exit(1);
}
const {
  DATA_CACHE_KEY,
  MONTH_CACHE_PREFIX,
  monthCacheKey,
  parseCacheEnvelope,
  isDashData,
  isMonthResponse,
  resolveFetch,
  offlineNoticeText,
} = require(planOut);

let failures = 0;
const assert = (name, cond, extra = '') => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const task = (id, title, done = false) => ({
  id,
  title,
  done,
  due: null,
  date: '2026-12-08',
  subject: '',
  material: '',
  materialId: null,
  parentId: null,
  est: null,
  created: '',
  hasChildren: false,
});
const data = {
  today: '2026-12-08',
  todayTasks: [task('t1', '解釈ポラリス THEME 25')],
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
const month = { ym: '2026-12', tasks: [task('t1', '解釈ポラリス THEME 25')], kadai: [] };

// キー
assert('data キー', DATA_CACHE_KEY === 'dash_data_cache_v1');
assert('month キー', monthCacheKey('2026-12') === `${MONTH_CACHE_PREFIX}2026-12`);

// 妥当性判定
assert('正しい DashData', isDashData(data));
assert('today 形式不正は弾く', !isDashData({ ...data, today: '12/08' }));
assert('todayTasks 欠落は弾く', !isDashData({ ...data, todayTasks: undefined }));
assert('タスク形不正は弾く', !isDashData({ ...data, todayTasks: [{ id: 1 }] }));
assert('openRecord 形不正は弾く', !isDashData({ ...data, openRecord: 'x' }));
assert('null は弾く', !isDashData(null));
assert('正しい MonthResponse', isMonthResponse(month, '2026-12'));
assert('ym 不一致は弾く', !isMonthResponse(month, '2026-11'));
assert('ym 形式不正は弾く', !isMonthResponse({ ...month, ym: '2026/12' }));
assert('tasks 欠落は弾く', !isMonthResponse({ ym: '2026-12', kadai: [] }));

// 封筒解析
const env = parseCacheEnvelope(
  JSON.stringify({ savedAt: 1765200000000, payload: data }),
  isDashData
);
assert('封筒を読める', env?.savedAt === 1765200000000 && env.payload.today === '2026-12-08');
assert('null は null', parseCacheEnvelope(null, isDashData) === null);
assert('壊れた JSON は null', parseCacheEnvelope('{oops', isDashData) === null);
assert(
  'savedAt 欠落は null',
  parseCacheEnvelope(JSON.stringify({ payload: data }), isDashData) === null
);
assert(
  'payload 形不正は null',
  parseCacheEnvelope(
    JSON.stringify({ savedAt: 1, payload: { today: 'x' } }),
    isDashData
  ) === null
);
assert(
  '配列は null',
  parseCacheEnvelope(JSON.stringify([1, 2]), isDashData) === null
);

// フォールバック判定
const isAuth = (e) => e?.status === 401;
const cache = { savedAt: 123, payload: data };
assert(
  '成功は fresh',
  resolveFetch({ ok: true, value: data }, cache, isAuth).kind === 'fresh'
);
const fb = resolveFetch({ ok: false, error: new Error('offline') }, cache, isAuth);
assert('失敗＋キャッシュは cache', fb.kind === 'cache' && fb.cachedAt === 123);
assert(
  '失敗＋キャッシュ無しは error',
  resolveFetch({ ok: false, error: new Error('offline') }, null, isAuth).kind === 'error'
);
assert(
  '401 はキャッシュがあっても error',
  resolveFetch({ ok: false, error: { status: 401 } }, cache, isAuth).kind === 'error'
);
assert(
  '5xx はキャッシュへ寄せる',
  resolveFetch({ ok: false, error: { status: 500 } }, cache, isAuth).kind === 'cache'
);

// 案内文（通信断のときだけ「通信できない」と出し、自動再取得を明示する）
const sameDay = offlineNoticeText(Date.parse('2026-12-08T09:30:00+09:00'), '2026-12-08');
assert(
  '同日は時刻のみ',
  sameDay === '通信できないため前回のデータを表示しています（09:30時点）・自動で再取得します',
  sameDay
);
const prevDay = offlineNoticeText(Date.parse('2026-12-07T21:05:00+09:00'), '2026-12-08');
assert(
  '前日は日付つき',
  prevDay === '通信できないため前回のデータを表示しています（12月7日 21:05時点）・自動で再取得します',
  prevDay
);

console.log(failures === 0 ? 'test47 ALL PASS' : `test47 FAILURES: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
