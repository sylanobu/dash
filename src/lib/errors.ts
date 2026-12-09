/**
 * 保存失敗の理由表示を全画面で統一するためのヘルパー。
 *
 * Expo のネイティブ例外は Error インスタンスでも message が空だったり、
 * code プロパティ側に情報があったりする。Error 以外（文字列・素の
 * オブジェクト）が throw される経路もあるため、拾えるものは全部拾って
 * 「理由なしの失敗表示」にならないようにする。
 */

/** 例外から人間が読める理由文字列を取り出す（無ければ空文字） */
export function errorText(e: unknown): string {
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    const msg = e.message || '';
    if (typeof code === 'string' && code && !msg.includes(code)) {
      return msg ? `${code}: ${msg}` : code;
    }
    return msg || e.name || '';
  }
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    const o = e as { message?: unknown; code?: unknown; name?: unknown };
    const msg = typeof o.message === 'string' ? o.message : '';
    const code = typeof o.code === 'string' ? o.code : '';
    if (code && msg && !msg.includes(code)) return `${code}: ${msg}`;
    if (msg) return msg;
    if (code) return code;
    if (typeof o.name === 'string') return o.name;
  }
  return '';
}

/** 失敗表示の末尾に付ける「（理由）」。理由が取れなければ空文字 */
export function errorReason(e: unknown): string {
  const t = errorText(e).replace(/\s+/g, ' ').trim();
  return t ? `（${t.slice(0, 100)}）` : '';
}
