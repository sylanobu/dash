import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import { prefEnabled } from './prefs';

// Phase 10（項目12）: 触覚フィードバック。
// 方針: 控えめに selection / light impact / success のみ。Web では無効。
// モジュールが使えない環境（古い Expo Go 等）でも落とさないよう、
// 呼び出しはすべて try/catch で包む。設定 OFF のときは何もしない。

const enabled = () => Platform.OS !== 'web' && prefEnabled('haptics');

let lastSelectionAt = 0;

/** 軽い選択フィードバック（ホイールの行送り、ドラッグのスナップ着地、タイマー開始） */
export function hapticSelection(): void {
  if (!enabled()) return;
  const now = Date.now();
  if (now - lastSelectionAt < 30) return; // ホイール高速送りでの連打を間引く
  lastSelectionAt = now;
  try {
    void Haptics.selectionAsync();
  } catch {
    /* noop */
  }
}

/** 軽いインパクト（タスク完了チェック、タイマー停止） */
export function hapticLight(): void {
  if (!enabled()) return;
  try {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  } catch {
    /* noop */
  }
}

/** 成功通知（保存成功、目標時間到達） */
export function hapticSuccess(): void {
  if (!enabled()) return;
  try {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } catch {
    /* noop */
  }
}
