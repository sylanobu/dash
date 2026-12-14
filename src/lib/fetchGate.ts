/**
 * 取得結果の世代判定（ローカルファースト描画の原則:
 * 同期結果はローカルより新しい場合だけ取り込む）。
 *
 * 同じ画面で取得が並行すると（フォーカス復帰＋再同期＋操作後の
 * 取り直しなど）、先に始めた古い取得が後から届いて新しい表示を
 * 上書きし、ちらつき・巻き戻りになる。取得ごとに世代番号を振り、
 * 最新世代の結果だけを画面へ反映する。
 */
export interface FetchGate {
  /** 取得開始時に呼び、世代番号を受け取る */
  begin: () => number;
  /** その世代が最新かどうか（古い取得結果は捨てる） */
  isCurrent: (generation: number) => boolean;
}

export function createFetchGate(): FetchGate {
  let latest = 0;
  return {
    begin: () => ++latest,
    isCurrent: (generation: number) => generation === latest,
  };
}
