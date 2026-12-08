import { Platform } from 'react-native';
import { clearCalCache } from './calStore';
import { clearDataCaches } from './dataCache';

/**
 * Phase 11（項目3）: 設定タブの「キャッシュを削除」。
 *
 * 消すもの:
 * - アプリのデータキャッシュ（Phase 11 のカレンダーキャッシュ。
 *   AsyncStorage の dash_cal_cache_v1）
 * - Web のみ: Cache Storage の全キャッシュ（ブラウザに残った古い
 *   バンドルで表示が壊れる事象への対処）
 *
 * 消さないもの（保持対象）:
 * - ログイントークン（dash_token: SecureStore / localStorage）
 * - ユーザー設定（pref_haptics 等のトグル類）
 * いずれも別のキー/保存領域にあるため、この関数は触らない。
 *
 * Web は削除後にキャッシュ回避パラメータ付きでハードリロードする。
 * ネイティブはデータキャッシュの削除のみ（呼び出し側でトースト表示）。
 */
export async function clearAppCache(): Promise<void> {
  await clearCalCache();
  // Phase 47: /api/data・/api/month の読み取りキャッシュも消す
  await clearDataCaches();
  if (Platform.OS !== 'web') return;
  try {
    if (typeof caches !== 'undefined') {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch {
    /* Cache Storage が無い環境では何もしない */
  }
  // ハードリロード（キャッシュ回避パラメータ付き）
  const url = new URL(window.location.href);
  url.searchParams.set('cachebust', String(Date.now()));
  window.location.replace(url.toString());
}
