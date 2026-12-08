// Hotfix 検証: ネイティブモジュール未搭載ランタイム（Expo Go・旧ビルド）で
// DashLiveActivity の取得が例外を投げず null になることを確認する。
// - DashLiveActivityModule.ts を tsc でコンパイルし、'expo' を
//   スタブ（requireOptionalNativeModule が null を返す）に差し替えて読む。
// - モジュールがある場合も返ることを確認する。
// - アプリ側ローダー（widgetSync / timerStartNotify / bgCheck）が
//   静的 import ではなく try/catch 付き遅延 require であることを確認する。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

let failures = 0;
const assert = (name, cond, extra = '') => {
  console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

const modSrc = fs.readFileSync(
  'modules/dash-live-activity/src/DashLiveActivityModule.ts',
  'utf8'
);
assert(
  'requireOptionalNativeModule を使う',
  modSrc.includes("requireOptionalNativeModule<DashLiveActivityModule>('DashLiveActivity')")
);
assert(
  'requireNativeModule の必須取得が残っていない',
  !modSrc.includes('requireNativeModule<') && !modSrc.includes('requireNativeModule(')
);

for (const rel of ['src/lib/widgetSync.ts', 'src/lib/timerStartNotify.ts', 'src/lib/bgCheck.ts']) {
  const src = fs.readFileSync(rel, 'utf8');
  assert(
    `${rel} は静的 import しない`,
    !/^import[^;]*DashLiveActivityModule/m.test(src)
  );
  assert(`${rel} は遅延 require を try/catch で囲む`, src.includes('try {') && src.includes('catch'));
}
const widgetSync = fs.readFileSync('src/lib/widgetSync.ts', 'utf8');
assert(
  'ExtensionStorage は生成可否まで確かめる',
  widgetSync.includes('new ctor(CODED_GROUP_ID)')
);

// TypeScript でトランスパイルし、expo スタブで読む
// （型検査自体は tsc --noEmit が担う）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-hotfix-'));
const projectRequire = createRequire(path.resolve('package.json'));
const ts = projectRequire('typescript');
const transpiled = ts.transpileModule(modSrc, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const outFile = path.join(tmp, 'DashLiveActivityModule.js');
fs.writeFileSync(outFile, transpiled.outputText);
assert('コンパイル出力がある', fs.existsSync(outFile));

function loadWithStub(optionalValue) {
  const stubDir = path.join(tmp, 'node_modules', 'expo');
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(
    path.join(stubDir, 'package.json'),
    JSON.stringify({ name: 'expo', main: 'index.js' })
  );
  fs.writeFileSync(
    path.join(stubDir, 'index.js'),
    `class NativeModule {}
exports.NativeModule = NativeModule;
exports.requireOptionalNativeModule = () => (${JSON.stringify(optionalValue)});
exports.requireNativeModule = () => { throw new Error("Cannot find native module 'DashLiveActivity'"); };
`
  );
  const req = createRequire(path.join(tmp, 'package.json'));
  delete req.cache[outFile];
  delete req.cache[path.join(stubDir, 'index.js')];
  return req(outFile).default;
}

let absentThrew = false;
let absentValue;
try {
  absentValue = loadWithStub(null);
} catch {
  absentThrew = true;
}
assert('モジュール無しでも例外にならない', !absentThrew);
assert('モジュール無しでは null が返る', absentValue === null);

const present = loadWithStub({ marker: 'present' });
assert('モジュール有りではそのまま返る', present?.marker === 'present');

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
