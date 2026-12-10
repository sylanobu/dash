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
  '    echo "[adhoc-entitlements] ERROR: entitlements not found for $NAME" >&2',
  '    exit 1',
  '  fi',
  '  echo "[adhoc-entitlements] signing $APPEX with $ENT"',
  '  codesign --force --sign - --entitlements "$ENT" "$APPEX"',
  '  if ! codesign -d --entitlements :- "$APPEX" 2>/dev/null | grep -q "application-groups"; then',
  '    echo "[adhoc-entitlements] ERROR: application-groups missing in $APPEX" >&2',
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
  '  echo "[adhoc-entitlements] ERROR: no appex found to sign" >&2',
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
  '  echo "[adhoc-entitlements] ERROR: app entitlements not found" >&2',
  '  exit 1',
  'fi',
  'echo "[adhoc-entitlements] signing app with $APP_ENT"',
  'codesign --force --sign - --entitlements "$APP_ENT" "$APP"',
  'if ! codesign -d --entitlements :- "$APP" 2>/dev/null | grep -q "application-groups"; then',
  '  echo "[adhoc-entitlements] ERROR: application-groups missing in app" >&2',
  '  exit 1',
  'fi',
  'echo "[adhoc-entitlements] OK: app + appex carry application-groups"',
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
        inputPaths: [],
        outputPaths: [],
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
