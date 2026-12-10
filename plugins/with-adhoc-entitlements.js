// App Group を SideStore 再署名後も効かせるための config plugin。
//
// 背景: CI は CODE_SIGNING_ALLOWED=NO でビルドするため、Mach-O に
// コード署名も __entitlements も入らない。AltSign はエンタイトルメントを
// コード署名からしか読まない（ldid::Entitlements）ため、そのままでは
// 再署名時に application-groups がプロファイルへ入らず、ウィジェット
// 拡張の App Group 読み書きが全て落ちる（2026-12-10 実バイナリで確定）。
//
// 対策: アプリターゲットの最後に Run Script フェーズを追加し、
// パッケージ前に appex → app の順でエンタイトルメント付きアドホック署名
// （codesign --sign -）を付ける。署名自体は SideStore が上書きするが、
// __entitlements セクションが残るため AltSign が読み取れる。
// ワークフロー（.github/workflows/）は編集せず、リポジトリ内ファイル
// だけで完結させる。スクリプトフェーズは CODE_SIGNING_ALLOWED=NO でも
// 実行される。Embed Foundation Extensions との前後は不定のため、
// スクリプトはビルド生成物の appex と埋め込み済み appex の両方を
// 署名し、順序に依存しない。
const { withXcodeProject } = require('@expo/config-plugins');

const PHASE_NAME = 'Ad-hoc sign with entitlements (SideStore)';

const SCRIPT = [
  'set -eu',
  'APP="$TARGET_BUILD_DIR/$WRAPPER_NAME"',
  'echo "[adhoc-entitlements] app: $APP"',
  'if [ ! -d "$APP" ]; then',
  '  echo "::error::[adhoc-entitlements] app bundle not found: $APP (phase ran too early)"',
  '  exit 1',
  'fi',
  '# 拡張（appex）を署名する。Embed Foundation Extensions の前後どちらで',
  '# 走っても効くよう、ビルド生成物と埋め込み済みの両方を対象にする',
  '# （Embed は署名済みバンドルをそのままコピーする）。',
  'sign_appex() {',
  '  APPEX="$1"',
  '  NAME=$(basename "$APPEX" .appex)',
  '  ENT=""',
  '  if [ -f "$SRCROOT/.targets/$NAME/generated.entitlements" ]; then',
  '    ENT="$SRCROOT/.targets/$NAME/generated.entitlements"',
  '  else',
  '    ENT=$(find "$SRCROOT/.targets/$NAME" -name "*.entitlements" 2>/dev/null | head -n 1)',
  '  fi',
  '  if [ -z "$ENT" ]; then',
  '    ENT=$(find "$SRCROOT" -name "$NAME.entitlements" | head -n 1)',
  '  fi',
  '  if [ -z "$ENT" ]; then',
  '    echo "::error::[adhoc-entitlements] entitlements not found for $NAME"',
  '    exit 1',
  '  fi',
  '  echo "[adhoc-entitlements] signing $APPEX with $ENT"',
  '  codesign --force --sign - --entitlements "$ENT" "$APPEX"',
  '  if ! codesign -d --entitlements :- "$APPEX" 2>/dev/null | grep -q "application-groups"; then',
  '    echo "::error::[adhoc-entitlements] application-groups missing in $APPEX"',
  '    exit 1',
  '  fi',
  '}',
  'FOUND_APPEX=0',
  'for APPEX in "$BUILT_PRODUCTS_DIR"/*.appex "$APP/PlugIns"/*.appex; do',
  '  [ -d "$APPEX" ] || continue',
  '  FOUND_APPEX=1',
  '  sign_appex "$APPEX"',
  'done',
  'if [ "$FOUND_APPEX" != "1" ]; then',
  '  echo "::error::[adhoc-entitlements] no appex found to sign (phase ran too early?)"',
  '  exit 1',
  'fi',
  '# 本体を署名する（--deep は使わない: 拡張の署名を保つ）',
  'APP_ENT=""',
  'if [ -n "${CODE_SIGN_ENTITLEMENTS:-}" ] && [ -f "$SRCROOT/$CODE_SIGN_ENTITLEMENTS" ]; then',
  '  APP_ENT="$SRCROOT/$CODE_SIGN_ENTITLEMENTS"',
  'else',
  '  APP_ENT=$(find "$SRCROOT" -name "$PRODUCT_NAME.entitlements" | head -n 1)',
  'fi',
  'if [ -z "$APP_ENT" ] || [ ! -f "$APP_ENT" ]; then',
  '  echo "::error::[adhoc-entitlements] app entitlements not found"',
  '  exit 1',
  'fi',
  'echo "[adhoc-entitlements] signing app with $APP_ENT"',
  'codesign --force --sign - --entitlements "$APP_ENT" "$APP"',
  'if ! codesign -d --entitlements :- "$APP" 2>/dev/null | grep -q "application-groups"; then',
  '  echo "::error::[adhoc-entitlements] application-groups missing in app"',
  '  exit 1',
  'fi',
  'echo "[adhoc-entitlements] OK: app + appex carry application-groups"',
  'mkdir -p "$DERIVED_FILE_DIR"',
  'touch "$DERIVED_FILE_DIR/adhoc-entitlements.stamp"',
  '',
].join('\n');

function findApplicationTargetUuid(project) {
  const targets = project.pbxNativeTargetSection();
  for (const [uuid, target] of Object.entries(targets)) {
    if (
      target &&
      typeof target === 'object' &&
      target.productType === '"com.apple.product-type.application"'
    ) {
      return uuid;
    }
  }
  const first = project.getFirstTarget();
  return first && first.uuid;
}

function withAdhocEntitlements(config) {
  config = withXcodeProject(config, (cfg) => {
    // 一時診断: 型チェック結果を Worker の client-log へ送る（CI ログが
    // 読めないため。原因判明後に外す）
    const project = cfg.modResults;
    const targetUuid = findApplicationTargetUuid(project);
    const diagName = 'Diag typecheck (temporary)';
    const diagExists = Object.values(
      project.hash.project.objects.PBXShellScriptBuildPhase || {}
    ).some(
      (ph) =>
        ph &&
        typeof ph === 'object' &&
        typeof ph.name === 'string' &&
        ph.name.includes(diagName)
    );
    if (targetUuid && !diagExists) {
      const diagScript = [
        'post_log() {',
        '  LABEL="$1" python3 -c "import json,os,sys; print(json.dumps({\"label\": os.environ[\"LABEL\"], \"message\": \"diag\", \"stack\": sys.stdin.read()[:3900]}))" | curl -s -X POST https://muse-dash.shirakatahidenobu.workers.dev/api/client-log -H "Content-Type: application/json" -d @- >/dev/null || true',
        '}',
        'echo "diag phase started" | post_log DIAG-START',
        'ls "$SRCROOT/../targets/widget" | post_log DIAG-LS',
        'xcodebuild -version | post_log DIAG-XCODE',
        'SDK=$(xcrun --sdk iphoneos --show-sdk-path)',
        'xcrun swiftc -typecheck -sdk "$SDK" -target arm64-apple-ios16.4 -module-name DashWidget "$SRCROOT"/../targets/widget/*.swift > /tmp/diag-widget.txt 2>&1 || true',
        'head -c 3900 /tmp/diag-widget.txt | post_log DIAG-W1',
        'tail -c +3901 /tmp/diag-widget.txt | head -c 3900 | post_log DIAG-W2',
        'xcrun swiftc -typecheck -sdk "$SDK" -target arm64-apple-ios16.4 -module-name app "$SRCROOT"/../native-app-intents/*.swift > /tmp/diag-app.txt 2>&1 || true',
        'head -c 3900 /tmp/diag-app.txt | post_log DIAG-A1',
        'echo "diag phase finished" | post_log DIAG-END',
      ].join('\n');
      project.addBuildPhase(
        [],
        'PBXShellScriptBuildPhase',
        diagName,
        targetUuid,
        { shellPath: '/bin/sh', shellScript: diagScript, inputPaths: [], outputPaths: [] }
      );
      const diagUuid = Object.keys(
        project.hash.project.objects.PBXShellScriptBuildPhase
      ).find((uuid) => {
        const ph = project.hash.project.objects.PBXShellScriptBuildPhase[uuid];
        return ph && typeof ph.name === 'string' && ph.name.includes(diagName);
      });
      const at = project.hash.project.objects.PBXNativeTarget[targetUuid];
      if (diagUuid && at && Array.isArray(at.buildPhases)) {
        const entry = at.buildPhases.find((item) => item.value === diagUuid);
        if (entry) {
          at.buildPhases = at.buildPhases.filter((item) => item.value !== diagUuid);
          at.buildPhases.unshift(entry);
        }
      }
    }
    return cfg;
  });
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const targetUuid = findApplicationTargetUuid(project);
    if (!targetUuid) {
      throw new Error('with-adhoc-entitlements: application target not found');
    }
    // 冪等性: 同名フェーズが既にあれば追加しない
    const phases = project.hash.project.objects.PBXShellScriptBuildPhase || {};
    const exists = Object.values(phases).some(
      (phase) =>
        phase &&
        typeof phase === 'object' &&
        typeof phase.name === 'string' &&
        phase.name.includes(PHASE_NAME)
    );
    if (!exists) {
      project.addBuildPhase([], 'PBXShellScriptBuildPhase', PHASE_NAME, targetUuid, {
        shellPath: '/bin/sh',
        shellScript: SCRIPT,
        // 入力宣言が無いと新ビルドシステムはフェーズをビルド開始直後に
        // 実行してしまう（バイナリ未生成で失敗する）。アプリと appex を
        // 入力に宣言し、リンク＋埋め込み後に走らせる。
        inputPaths: [
          '"$(TARGET_BUILD_DIR)/$(WRAPPER_NAME)"',
          '"$(BUILT_PRODUCTS_DIR)/DashWidget.appex"',
          '"$(SRCROOT)/app/app.entitlements"',
          '"$(SRCROOT)/.targets/DashWidget/generated.entitlements"',
        ],
        outputPaths: ['"$(DERIVED_FILE_DIR)/adhoc-entitlements.stamp"'],
      });
    }
    // Embed Foundation Extensions より後で走らせる必要がある（appex が
    // 埋め込まれた後でないと署名できない）。プラグイン実行順によっては
    // Embed フェーズが後から追加されるため、最後尾へ明示的に移動する。
    const scriptPhases =
      project.hash.project.objects.PBXShellScriptBuildPhase || {};
    const phaseUuid = Object.keys(scriptPhases).find((uuid) => {
      const phase = scriptPhases[uuid];
      return (
        phase &&
        typeof phase === 'object' &&
        typeof phase.name === 'string' &&
        phase.name.includes(PHASE_NAME)
      );
    });
    // codesign はバンドル内へ書き込むため、スクリプトサンドボックスを
    // アプリターゲットで無効化する（Xcode 26 の既定で有効だと失敗する）。
    const targetName = String(
      project.hash.project.objects.PBXNativeTarget[targetUuid].name
    ).replace(/"/g, '');
    for (const configName of ['Debug', 'Release']) {
      project.updateBuildProperty(
        'ENABLE_USER_SCRIPT_SANDBOXING',
        'NO',
        configName,
        targetName
      );
    }
    const target = project.hash.project.objects.PBXNativeTarget[targetUuid];
    if (phaseUuid && target && Array.isArray(target.buildPhases)) {
      const entry = target.buildPhases.find((item) => item.value === phaseUuid);
      if (entry) {
        target.buildPhases = target.buildPhases.filter(
          (item) => item.value !== phaseUuid
        );
        target.buildPhases.push(entry);
      }
    }
    return cfg;
  });
}

module.exports = withAdhocEntitlements;
