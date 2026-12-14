/**
 * 再生ボタン→ホームのタイマー位置を開くための画面間合図
 * （本人指示 2026-12-12「再生を押したらホームというかタイマーの場所を
 * 開くようにしたい。フォーカスモードではない」）。
 *
 * 課題タブの再生は押した瞬間にホームへ移動するが、ホームの
 * スクロール位置が残っているとタイマーカードが見えない場合がある。
 * 開始側が requestHomeTimerScroll() を出し、ホームが受けて
 * 最上部（タイマーカード）までスクロールする。ホームが未マウントの
 * 場合は保留され、マウント時に消費される。
 *
 * 開始送信の結果（queued/failed）の通知も、移動後のホーム側で
 * 出せるよう同じ経路で渡す。
 */

let pendingScroll = false;
const scrollListeners = new Set<() => void>();
let pendingFlash: string | null = null;
const flashListeners = new Set<(message: string) => void>();

/** ホームのタイマー位置（最上部）までスクロールするよう依頼する */
export function requestHomeTimerScroll(): void {
  pendingScroll = true;
  scrollListeners.forEach((cb) => cb());
}

/** 保留中のスクロール依頼を消費する（あれば true） */
export function consumeHomeTimerScroll(): boolean {
  const v = pendingScroll;
  pendingScroll = false;
  return v;
}

export function subscribeHomeTimerScroll(cb: () => void): () => void {
  scrollListeners.add(cb);
  return () => {
    scrollListeners.delete(cb);
  };
}

/** ホーム側でトースト表示するメッセージを渡す */
export function postHomeFlash(message: string): void {
  pendingFlash = message;
  flashListeners.forEach((cb) => cb(message));
}

/** 保留中のホーム向けメッセージを消費する */
export function consumeHomeFlash(): string | null {
  const v = pendingFlash;
  pendingFlash = null;
  return v;
}

export function subscribeHomeFlash(
  cb: (message: string) => void
): () => void {
  flashListeners.add(cb);
  return () => {
    flashListeners.delete(cb);
  };
}
