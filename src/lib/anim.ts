import { Easing } from 'react-native-reanimated';

// Web 版 App.jsx のモーション定数が正:
//   SPRING = { type: "spring", stiffness: 480, damping: 34 }
//   SHEET_SPRING = { type: "spring", stiffness: 300, damping: 29 }
//   時間割のグライド = 180ms cubic-bezier(.25,.8,.3,1)
export const SPRING = { stiffness: 480, damping: 34 } as const;
export const GLIDE_EASING = Easing.bezier(0.25, 0.8, 0.3, 1);
export const GLIDE_MS = 180;

// Phase 9/11 でポップアップ等のバネを弱めてきたが、Phase 13 でユーザーが
// 「全体のアニメーションはまだ強く、サイドバーのアニメーションが最適」と
// 評価した。基準はサイドバー/タブバーのピルのバネ特性そのもの:
//   PILL_SPRING = { stiffness: 380, damping: 30, mass: 0.9 }（ζ≈0.81）
// ポップアップ/パネル/シート/トースト/進捗バーなど UI 部品のバネは
// すべてこの値に統一する（サイドバー自体は不変・同じ定数を参照するだけ）。
// 時刻ホイールの慣性物理とドラッグのグライド（ジェスチャ追随系）は対象外。
export const PILL_SPRING = { stiffness: 380, damping: 30, mass: 0.9 } as const;
export const POPUP_SPRING = PILL_SPRING;
export const PANEL_SPRING = PILL_SPRING;
export const SHEET_SPRING = PILL_SPRING;
