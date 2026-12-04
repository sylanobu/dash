# Muse Dash RN（Phase 1 試作）

React Native + Reanimated への移行検証プロジェクト。現行の Web 版（muse-dash-api）は本番のまま並行稼働し、こちらは試作専用。

- Expo SDK 58（managed）/ React Native 0.88 / React 19
- ナビゲーション: Expo Router（`src/app/`）
- ドラッグ: react-native-gesture-handler + react-native-reanimated 4
- トークン保存: expo-secure-store（Web は localStorage フォールバック）
- Web 出力: react-native-web

## 画面（Phase 1）

- ログイン: パスワード1回入力 → Worker の `POST /api/auth/login` でトークン取得し保存。以後は `Authorization: Bearer` で `/api/*` を呼ぶ（Worker 側はクッキー値と同一トークンを受理するよう追加済み。既存のクッキー認証は無変更）
- ホーム: 今日のタスク（遅れ分離・超過バッジ・トグル・▶開始）、学習タイマー（開始/終了・経過表示）、今日の記録、今週の学習時間と進捗バー
- 時間割: 週表示（月–日・0:00–24:00・終日帯・現在時刻ライン）。予定ブロックは長押し（260ms）で掴み、transform のみで 1:1 追従、離すと 30分スナップへ滑って楽観更新 → `POST /api/calendar/update`。繰り返し予定と終日予定はドラッグ不可

## 開発

```bash
npm install
npx expo start          # 開発サーバー
npx expo export --platform web --output-dir dist   # Web ビルド（API_BASE=本番）
npx tsc --noEmit        # 型チェック
npx expo lint           # lint
```

API の接続先は `EXPO_PUBLIC_API_BASE`（未指定時は本番 Worker）。

## ローカル検証（モック）

実パスワードを使わずに全画面を検証する仕組みが `verify/` にある。

```bash
node verify/mock-server.mjs &        # モック API（ログインPW: testpw）
EXPO_PUBLIC_API_BASE=http://127.0.0.1:8788 npx expo export --platform web --output-dir dist-verify
node verify/shot.mjs                 # Puppeteer で 390px 撮影（verify/shots/）
node verify/shot-prod-login.mjs      # 本番ビルドのログイン画面だけ確認
```

ブラウザからローカルサーバーへ直接届かない環境のため、撮影はワークスペース確立方式（リクエストインターセプト＋Node 側中継）で行う。

## Phase 2 以降

- 残り画面: 課題タブ、統計タブ、予定の追加/編集ポップアップ、記録の編集、タスク編集（実施日移動・削除）
- 時間割: リサイズ（上下端ハンドル）、日ヘッダーの固定、タップで編集ポップアップ
- EAS Build のセットアップ（要ユーザーの Expo アカウント）と SideStore 配布、トークン認証での実機確認
