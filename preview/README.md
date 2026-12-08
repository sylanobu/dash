# ウィジェット実物プレビュー（PNG）

ウィジェットの SwiftUI を iPhone 16e の実寸（pt）で描画し、PNG で確認するためのハーネス。
モック画像は実寸とずれて誤解のもとになるため、実物の View をそのまま描く。

## 仕組み

- `project.yml`（XcodeGen）が最小の iOS アプリ＋単体テストを生成する
- テストは `../targets/widget/` の実ファイル（コピーではない）をコンパイルし、
  ImageRenderer（scale 3）で各表示を PNG 化する
- 出力先は環境変数 `PREVIEW_EXPORT_DIR`（xcodebuild からは
  `TEST_RUNNER_PREVIEW_EXPORT_DIR` で渡す）
- Expo の prebuild / .ipa ビルドには一切関与しない

## 有効化（初回だけ）

GitHub App からは `.github/workflows/` を作れないため、
`widget-previews.workflow.yml` を GitHub の Web UI で
`.github/workflows/widget-previews.yml` として1回だけ貼る。

1. https://github.com/sylanobu/dash/actions を開く
2. 「New workflow」→「set up a workflow yourself」
3. `widget-previews.workflow.yml` の中身を貼ってコミット

以後は Actions の「Widget Previews」から手動実行、または
`preview/**` / `targets/widget/**` への push で自動実行され、
成果物 `widget-previews` に PNG が入る。

## ローカル実行（Mac がある場合）

```bash
cd preview
brew install xcodegen
xcodegen generate
xcodebuild test -project WidgetPreviews.xcodeproj -scheme WidgetPreviews \
  -destination 'platform=iOS Simulator,name=iPhone 16e' \
  TEST_RUNNER_PREVIEW_EXPORT_DIR="$PWD/preview-pngs"
```

Phase 48 (2026-12-09): RenderTests injects widgetFamily per render
(familyOverride) and covers normal/running/paused/all-done/overdue/
empty/tomorrow/ended/stale states for tasks, schedule, countdown,
accessories, and Live Activity surfaces.
