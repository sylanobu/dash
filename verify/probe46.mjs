// Phase 46 検証: ウィジェット直接操作まわりの Web 経路（no-op であること）、
// タイマー一時停止・再開（セグメントモデル）、設定トグルの動作。
// - Web ではウィジェット同期が何も壊さず、ホーム／タイマー／タスク完了が
//   従来どおり動くことを確認する（ネイティブ側は実機確認）。
// - 一時停止で記録区間が閉じ、再開で新しい区間が始まることを確認する。
// - 設定にバッジ／締切リマインダー／タイマー開始通知／新着チェックが出て、
//   トグルが永続化されることを確認する（Web では通知・BG は使えない旨の
//   案内表示になる）。
// 前提: mock-server.mjs が 8788 で起動済み、dist-verify が
// EXPO_PUBLIC_API_BASE=http://127.0.0.1:8788 でビルド済み。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(
  '/home/hatch/workspace/goals/personal-muse-dash/files/muse-dash-api/work/repro2/package.json'
);
const puppeteer = require('puppeteer');

const ROOT = path.resolve('dist-verify');
const OUT = path.resolve('verify/shots');
fs.mkdirSync(OUT, { recursive: true });
const ORIGIN = 'https://muse-dash.shirakatahidenobu.workers.dev';
const MOCK = 'http://127.0.0.1:8788';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const assert = (name, cond, extra = '') => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const loginRes = await fetch(`${MOCK}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password: 'testpw' }),
});
const { token } = await loginRes.json();
const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
async function mockData() {
  const r = await fetch(`${MOCK}/api/data`, { headers: auth });
  return r.json();
}

const browser = await puppeteer.launch({ pipe: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.emulate({
  viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
});
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 250)));
await page.setRequestInterception(true);
page.on('request', async (req) => {
  const u = req.url();
  try {
    if (u.startsWith(MOCK)) {
      const init = { method: req.method(), headers: req.headers() };
      if (req.method() === 'POST') init.body = req.postData();
      const r = await fetch(u, init);
      return req.respond({
        status: r.status,
        contentType: 'application/json',
        body: await r.text(),
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        },
      });
    }
    if (u.startsWith(ORIGIN)) {
      const p = new URL(u).pathname;
      if (p === '/' || p === '/login' || p.startsWith('/(tabs)') || !path.extname(p)) {
        return req.respond({
          status: 200,
          contentType: 'text/html',
          body: fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'),
        });
      }
      const file = path.join(ROOT, p);
      if (fs.existsSync(file)) {
        const ct = p.endsWith('.js')
          ? 'text/javascript'
          : p.endsWith('.css')
            ? 'text/css'
            : 'application/octet-stream';
        return req.respond({ status: 200, contentType: ct, body: fs.readFileSync(file) });
      }
      return req.respond({ status: 404, body: 'nf' });
    }
    return req.abort();
  } catch {
    try { return req.abort(); } catch { /* noop */ }
  }
});

const xp = (text) => `xpath/// *[contains(normalize-space(.), "${text}")]`;
async function findText(text, timeout = 20000) {
  return page.waitForSelector(xp(text), { timeout });
}
async function textPoint(text) {
  return page.evaluate((t) => {
    const els = [...document.querySelectorAll('*')].filter(
      (e) => e.textContent?.trim() === t
    );
    if (!els.length) return null;
    els.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return ra.width * ra.height - rb.width * rb.height;
    });
    const el = els[0];
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, text);
}
async function tapText(text) {
  await findText(text);
  await sleep(250);
  const pt = await textPoint(text);
  if (!pt) throw new Error(`not found: ${text}`);
  await page.touchscreen.tap(pt.x, pt.y);
}
/** 部分一致でタップ（教材名プレフィックス付きタイトル用） */
async function tapContains(text) {
  await findText(text);
  await sleep(250);
  const pt = await page.evaluate((t) => {
    const els = [...document.querySelectorAll('*')].filter((e) =>
      e.textContent?.includes(t)
    );
    if (!els.length) return null;
    els.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return ra.width * ra.height - rb.width * rb.height;
    });
    const el = els[0];
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, text);
  if (!pt) throw new Error(`not found (contains): ${text}`);
  await page.touchscreen.tap(pt.x, pt.y);
}
async function tapAria(label) {
  const h = await page.waitForSelector(`[aria-label="${label}"]`, { timeout: 20000 });
  await h.tap();
}
/** スクロール位置を合わせてから aria-label 要素をタップ（画面外のスイッチ用） */
async function tapAriaScrolled(label) {
  await page.waitForSelector(`[aria-label="${label}"]`, { timeout: 20000 });
  const pt = await page.evaluate((l) => {
    const el = document.querySelector(`[aria-label="${l}"]`);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, label);
  await sleep(400);
  const pt2 = await page.evaluate((l) => {
    const el = document.querySelector(`[aria-label="${l}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, label);
  const p = pt2 || pt;
  if (!p) throw new Error(`not found (aria): ${label}`);
  await page.touchscreen.tap(p.x, p.y);
}
async function bodyText() {
  return page.evaluate(() => document.body.innerText || '');
}
async function waitBodyIncludes(text, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if ((await bodyText()).includes(text)) return true;
    await sleep(250);
  }
  return false;
}
async function prefBadge() {
  return page.evaluate(() => localStorage.getItem('pref_badge'));
}
async function prefValue(key) {
  return page.evaluate((k) => localStorage.getItem(k), key);
}

console.log('== Phase 45: ウィジェット同期（Web no-op）＋バッジ設定 ==');
await page.goto(ORIGIN + '/', { waitUntil: 'networkidle0', timeout: 60000 });
await sleep(1200);
const pw = await page.$('input[type="password"]');
if (pw) {
  await pw.type('testpw');
  await tapText('開く');
}
assert('ホームが表示される', await waitBodyIncludes('今日のタスク', 20000));
await sleep(1000);
await page.screenshot({ path: path.join(OUT, 'p46-home.png') });

// タスク完了（widgetSync の noteDashData 経路を通る。Web では no-op）
const d0 = await mockData();
const target = d0.todayTasks.find((t) => !t.done);
assert('未完了タスクがある', !!target, target?.title);
await tapContains(target.title.slice(-8));
await sleep(1500);
const d1 = await mockData();
assert(
  'タスク完了がサーバーへ反映',
  d1.todayTasks.find((t) => t.id === target.id)?.done === true
);

// タイマー開始→一時停止→再開→終了（セグメントモデル。Live Activity
// 同期経路を通る。Web では no-op）
const nameInput = await page.waitForSelector('input[placeholder="内容を自由入力"]', { timeout: 15000 });
await nameInput.type('ウィジェット検証');
await tapText('はじめる');
assert('タイマー計測中表示', await waitBodyIncludes('終了する', 10000));
assert('計測中は一時停止ボタンが出る', (await bodyText()).includes('一時停止'));
await sleep(1200);
await tapText('一時停止');
assert('一時停止中表示', await waitBodyIncludes('一時停止中', 10000));
assert('一時停止中は再開ボタンが出る', (await bodyText()).includes('再開する'));
await sleep(800);
const dPause = await mockData();
assert('一時停止で計測中記録が閉じる', dPause.openRecord === null);
assert(
  '一時停止で第1区間が記録される',
  dPause.todayRecords.filter((r) => r.name === 'ウィジェット検証').length === 1,
  String(dPause.todayRecords.filter((r) => r.name === 'ウィジェット検証').length)
);
await tapText('再開する');
assert('再開で計測中に戻る', await waitBodyIncludes('一時停止', 10000));
assert('再開後は一時停止中表示が消える', !(await bodyText()).includes('一時停止中'));
await sleep(1200);
await tapText('終了する');
assert('終了で記録が一覧に出る', await waitBodyIncludes('ウィジェット検証', 10000));
await sleep(1000);
const d2 = await mockData();
assert('タイマー終了がサーバーへ反映', d2.openRecord === null);
assert(
  '一時停止・再開で記録が2区間になる',
  d2.todayRecords.filter((r) => r.name === 'ウィジェット検証').length === 2,
  String(d2.todayRecords.filter((r) => r.name === 'ウィジェット検証').length)
);
await page.screenshot({ path: path.join(OUT, 'p46-after-timer.png') });

// 設定: バッジ表示トグルとウィジェット案内
await tapAria('設定');
assert('バッジ表示トグルがある', await waitBodyIncludes('バッジ表示', 15000));
assert(
  'ウィジェット案内がある',
  (await bodyText()).includes('ウィジェットはホーム画面を長押し')
);
assert(
  '直接操作の案内がある',
  (await bodyText()).includes('再生ボタンでタイマーを直接開始')
);
assert('pref_badge 既定は未保存（ON 既定）', (await prefBadge()) === null);
await tapAriaScrolled('バッジ表示');
await sleep(600);
assert('バッジ OFF が保存される', (await prefBadge()) === '0', String(await prefBadge()));
await tapAriaScrolled('バッジ表示');
await sleep(600);
assert('バッジ ON が保存される', (await prefBadge()) === '1', String(await prefBadge()));

// 締切リマインダー（Web では通知不可の案内。トグル自体は永続化される）
assert('締切リマインダートグルがある', (await bodyText()).includes('締切リマインダー（前日7:00）'));
assert('pref_deadline_notify 既定は未保存（ON 既定）', (await prefValue('pref_deadline_notify')) === null);
await tapAriaScrolled('締切リマインダー（前日7:00）');
await sleep(600);
assert('締切リマインダー OFF が保存される', (await prefValue('pref_deadline_notify')) === '0', String(await prefValue('pref_deadline_notify')));
await tapAriaScrolled('締切リマインダー（前日7:00）');
await sleep(600);
assert('締切リマインダー ON が保存される', (await prefValue('pref_deadline_notify')) === '1', String(await prefValue('pref_deadline_notify')));

// タイマー開始の通知
assert('タイマー開始通知トグルがある', (await bodyText()).includes('タイマー開始の通知'));
assert(
  'タイマー開始通知の説明がある',
  (await bodyText()).includes('一時停止からの再開では出ず')
);
assert('pref_timer_start_notify 既定は未保存（ON 既定）', (await prefValue('pref_timer_start_notify')) === null);
await tapAriaScrolled('タイマー開始の通知');
await sleep(600);
assert('タイマー開始通知 OFF が保存される', (await prefValue('pref_timer_start_notify')) === '0', String(await prefValue('pref_timer_start_notify')));
await tapAriaScrolled('タイマー開始の通知');
await sleep(600);
assert('タイマー開始通知 ON が保存される', (await prefValue('pref_timer_start_notify')) === '1', String(await prefValue('pref_timer_start_notify')));

// 新着チェック（Web ではアプリ版のみの案内。トグル自体は永続化される）
assert('新着チェック欄がある', (await bodyText()).includes('新着チェック'));
assert(
  '新着チェックの遅延説明がある',
  (await bodyText()).includes('数十分〜数時間遅れることがあります')
);
assert(
  'Web では新着チェック不可の案内が出る',
  (await bodyText()).includes('この環境では新着チェックは使えません')
);
assert('pref_bg_check 既定は未保存（ON 既定）', (await prefValue('pref_bg_check')) === null);
await tapAriaScrolled('新着チェック');
await sleep(600);
assert('新着チェック OFF が保存される', (await prefValue('pref_bg_check')) === '0', String(await prefValue('pref_bg_check')));
await tapAriaScrolled('新着チェック');
await sleep(600);
assert('新着チェック ON が保存される', (await prefValue('pref_bg_check')) === '1', String(await prefValue('pref_bg_check')));
await page.screenshot({ path: path.join(OUT, 'p46-settings.png') });

// 試験カウントダウン（既定値と試験名の保存）
assert('試験カウントダウン欄がある', (await bodyText()).includes('試験カウントダウン'));
assert('試験日既定が表示される', (await bodyText()).includes('1月17日'));
assert('試験までの日数表示がある', (await bodyText()).includes('共テ体験受験まであと'));
const examInput = await page.waitForSelector('input[placeholder="共テ体験受験"]', { timeout: 15000 });
await examInput.evaluate((el) => {
  el.scrollIntoView({ block: 'center' });
  el.focus();
  el.setSelectionRange(0, el.value.length);
});
await sleep(300);
await page.keyboard.type('共テ本番');
await tapText('試験名を保存');
await sleep(800);
assert('試験名が保存される', (await prefValue('pref_exam_name')) === '共テ本番', String(await prefValue('pref_exam_name')));
assert('試験名変更が画面へ反映', (await bodyText()).includes('共テ本番まであと'));

// すべて再同期（syncWidgetNow は Web では即時 return）
await tapText('すべて再同期');
assert('再同期が完了する', await waitBodyIncludes('すべて再同期しました', 30000));

assert('ページエラーなし', pageErrors.length === 0, pageErrors.join(' | '));

await browser.close();
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
