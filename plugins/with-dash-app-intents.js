// Phase 46: AppIntents（ショートカット／LiveActivityIntent）を
// アプリターゲットへ入れる config plugin。
//
// AppIntents のメタデータ抽出はアプリターゲットにコンパイルされた
// 型だけを拾う（静的 pod 内の宣言は拾われない）ため、
// native-app-intents/ の Swift を ios/<ProjectName>/DashAppIntents/
// へコピーし、アプリターゲットの Sources へ追加する。
// ios/ は CNG 生成物なので手で作らず、この plugin 経由でのみ触る。
const fs = require('fs');
const path = require('path');
const { withDangerousMod, withXcodeProject } = require('@expo/config-plugins');

const GROUP = 'DashAppIntents';
const FILES = [
  'AppGroupResolver.swift',
  'WidgetServer.swift',
  'SnapshotModels.swift',
  'TimerActivityAttributes.swift',
  'WidgetActionStore.swift',
  'WidgetIntents.swift',
  'DashShortcuts.swift',
];

function withDashAppIntentsFiles(config) {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const srcDir = path.join(cfg.modRequest.projectRoot, 'native-app-intents');
      const destDir = path.join(
        cfg.modRequest.platformProjectRoot,
        cfg.modRequest.projectName,
        GROUP
      );
      fs.mkdirSync(destDir, { recursive: true });
      for (const file of FILES) {
        fs.copyFileSync(path.join(srcDir, file), path.join(destDir, file));
      }
      return cfg;
    },
  ]);
}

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

function withDashAppIntentsSources(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const projectName = cfg.modRequest.projectName;
    let groupKey = project.findPBXGroupKey({ name: GROUP });
    if (!groupKey) {
      const group = project.addPbxGroup([], GROUP, `${projectName}/${GROUP}`);
      groupKey = group.uuid;
    }
    // addPbxGroup はグループを作るだけで親に接続しない。孤児グループのままだと
    // Xcode がファイルパスをプロジェクトルート（ios/）基準で解決し、
    // "Build input files cannot be found: ios/<file>" になる。
    // メイングループの子として明示的に接続する。
    const mainGroupUuid = project.getFirstProject().firstProject.mainGroup;
    const mainGroup = project.getPBXGroupByKey(mainGroupUuid);
    const alreadyChild = (mainGroup.children || []).some(
      (child) => child && child.value === groupKey
    );
    if (!alreadyChild) {
      project.addToPbxGroup(groupKey, mainGroupUuid);
    }
    const targetUuid = findApplicationTargetUuid(project);
    if (!targetUuid) {
      throw new Error('with-dash-app-intents: application target not found');
    }
    for (const file of FILES) {
      if (project.hasFile(file)) continue;
      const added = project.addSourceFile(file, { target: targetUuid }, groupKey);
      if (!added) {
        throw new Error(`with-dash-app-intents: failed to add ${file}`);
      }
    }
    return cfg;
  });
}

module.exports = (config) =>
  withDashAppIntentsSources(withDashAppIntentsFiles(config));
