import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type {
  DashTask,
  RecordSheetDay,
  RecordSheetWeek,
  StatsDay,
} from '../lib/api';
import { WEEK, addDays, parseYmd } from '../lib/date';

/**
 * 学習記録表（学校提出様式）のシート描画とデータ組み立て。
 *
 * 様式の出典: 学校の紙様式「学習記録表」（ユーザーが送った様式画像 IMG_5039）。
 * アプリのテーマには寄せず、紙のレイアウトをそのまま再現する。
 *   冒頭: 「学習記録表」+ 期間（◯月◯日（月）〜◯月◯日（日））。
 *         様式にある「組・番・名前」欄はユーザー指示（2026-12-05）で置かない。
 *         ■1週間の目標 / ■1週間の目標学習時間 — 週間記録DB（Worker が
 *         /api/record-sheet の week で返す）から描く。行が無い週は紙と
 *         同様に空欄（手書き欄）。捏造しない。
 *   表の列: 月日・行事 | 曜 | 課題の提出 |
 *           1日の記録（起床時間：▲ 就寝時間：● 自宅学習時間：←→） | 1日の振り返り
 *           ※様式の「今日すること」列はユーザー指示（2026-12-05）で廃止し、
 *           代わりに「課題の提出」（締切のもの）専用列を置く意図的な乖離。
 *           様式監査で「今日すること」に戻さないこと。
 *           ※様式の「部活動・習い事などの予定」列もユーザー指示
 *           （2026-12-05）で置かない意図的な乖離。空いた幅は帯（flex）が
 *           吸収して広がる。様式監査で戻さないこと。
 *   「1日の記録」帯: AM3:00〜翌AM3:00 の24時間軸（1時間ごとの目盛り＋
 *           30分ごとの短い補助目盛り）。時刻ラベルは24時間表記
 *           （3,4,…,23,0,1,2。AM/PM 表記は置かない — ユーザー指示
 *           2026-12-05 による意図的な乖離。様式監査で戻さないこと）。
 *           ▲=起床、●=就寝、
 *           学習セッションは科目色の角丸バー＋真上に「教材 | 内容」
 *           ラベル（記録一覧の recordLabel と同じ規則。内容が無い記録は
 *           教材名のみ — ユーザー指示 2026-12-05）。
 *           Phase 40（ユーザー決定 2026-12-06）: 矢印は廃止。バーは
 *           時間軸の上に中心を合わせて置き（左端=開始・右端=終了）、
 *           塗りは科目色（課題・未判定はグレー）。ラベルは黒・予定名と
 *           同じ大きさで、開始端アンカー＋重なる分だけ段ずらし。
 *           セッションの開始・終了位置にはラベル段から軸まで補助線を
 *           引く。描画機構も react-native-svg をやめ、帯は絶対配置
 *           View のみで描く（横位置は全要素とも分→% の単一スケール。
 *           先生用ページと同一仕様）。
 *           セッションはタイマー記録（Worker が AM3:00 帰属で日別に返す）。
 *           ※様式の帯は AM4:00 起点だが、ユーザー指示（2026-12-05）で
 *           AM3:00 起点に変更した意図的な乖離（2026-12-13 に AM2:00 から AM3:00 へ。記録の切り替えと統一）。様式監査で戻さないこと。
 *           帯の背景には生活スパン（計画カレンダー＝生活カレンダーの全
 *           イベント、ユーザー決定 2026-12-05）を薄く敷く。Worker が帯窓と
 *           重なる日ごとに lifeSpans として返し、ここで軸座標へ変換する。
 *           背景の塗りは重なる・接するスパンを和集合にマージしてから単一の
 *           薄さで描く（重なった部分だけ濃くなるのを防ぐ — Phase 23）。
 *           その上で、元のスパンの開始・終了位置にだけ細い縦線を控えめに
 *           入れ、予定同士の切り替わりが少しだけ分かるようにする
 *           （Phase 23 追加調整、ユーザー指示 2026-12-05「切り替わり少し
 *           だけ分かりやすく」）。
 *           予定名は元のスパンごとに帯の上部へ小さく薄く出す（Phase 23、
 *           ユーザー指示 2026-12-05「予定名も入れたい」）。
 *           Phase 24（ユーザー指示 2026-12-05）: 予定名は帯上部の固定
 *           1段に並べ（旧2段は廃止）、文字は 7px に縮小。グレーの塗り
 *           自体はユーザーが問題なしと判断したため Phase 23 のまま
 *           変えない。
 *           Phase 25（ユーザー指示 2026-12-05 14:19）: 睡眠の名前は
 *           朝・尻尾の両区間に出す（Phase 24 の「朝の区間のみ」は
 *           ユーザー決定で撤回。様式監査で Phase 24 仕様に戻さない
 *           こと）。尻尾区間のラベルは ●（就寝）と重なる場合に ● の
 *           直後へずらす。▲/● も予定名と同じ固定段に置き、マークと
 *           名前が1行に読めるようにする。
 *           ▲/●/矢印はその前面に出す。
 *           休憩は様式どおり帯に出さない（自宅学習時間のみ）。
 *   1日の振り返り: 「学習時間（ ◯ ）時間」+ ○△×（該当を丸で囲む）+ 振り返りメモ。
 *           ○△× は Phase 26（ユーザー決定 2026-12-05）で自己評価が正:
 *           日次振り返りDBの「評価」に保存値があればそれを使い、無い場合
 *           だけ従来の自動判定（タスク完了率）にフォールバックする。
 *           週の○△×（フッター）も同じ規則（週間記録DBの「評価」優先）。
 *           Phase 50（ユーザー指示 2026-12-10）: シートは画像として書き出
 *           されるため振り返りは全文表示（省略・スクロールなし）。振り返り
 *           は帯の右側の列で、長いと行全体の高さが伸びるが、帯の内部では
 *           伸ばしていいのは「記録」部分（記録ラベル段＋セッションバー）
 *           の余白だけ。時間軸と予定ストリップは帯の下端に固定し、位置・
 *           高さとも振り返りの長さで変わらない（右列が伸びる分は記録
 *           ラベル段の上の余白として吸収される）。あわせて振り返り欄を
 *           コンパクト化（メモ 8.5→8px、○△× 25→21px、余白を絞る）。
 *           先生用ページ（Worker tpWeeklyHtml）も同一仕様。
 *   末尾: ★1週間の振り返り（週間記録DBの保存値、無ければ空欄）|
 *         ■1週間の合計学習時間（ ◯ ）時間 + ○△×。
 *         様式の「■担任コメント欄」「担任印」はユーザー指示（2026-12-05）で
 *         置かない意図的な乖離（様式監査で戻さないこと）。空いた幅は
 *         振り返り側へ広げて配分する。
 * 学習時間の数値の正は統計タブと同じ /api/stats の実測分（必ず一致させる）。
 * 締切のものは「課題の提出」列にその日の分だけを置く。
 * DB のタイムライン文字列は帯（セッション実データ）に置き換えたため使わない。
 */

export interface BandSession {
  /** 帯軸上の開始（AM3:00 = 0 とした分、0..1440 にクランプ済み） */
  startMin: number;
  /** 帯軸上の終了（同上、startMin より大きい） */
  endMin: number;
  /** 「教材 | 内容」ラベル（内容が無ければ教材名のみ） */
  label: string;
  /** 科目バケット（英語・数学・国語・日本史・その他）。バーの色分け用。
   * 課題・未判定は null（グレーで描く） */
  subject: string | null;
}

/** 帯の背景スパン（軸座標に変換・クランプ済み、元のイベント単位） */
export interface BandLifeSpan {
  startMin: number;
  endMin: number;
  /** 予定名（帯の上部に小さく出す） */
  title: string;
  /** 睡眠スパンか（Worker の sleep フラグ。予定名の出し分けに使う） */
  sleep: boolean;
}

/** 帯の背景の塗り区間（行ごとに重なりを和集合にマージ済み・単一の薄さで描く） */
export interface BandLifeFill {
  startMin: number;
  endMin: number;
  /** ストリップの行（0=上、1=下）。Phase 49: 重なる予定は2行に分ける */
  lane: number;
}

/** 背景スパンの予定名ラベル（ストリップの行ごとに配置済み） */
export interface BandLifeLabel {
  /** ラベル左端（帯軸の分）= スパンの開始位置 */
  startMin: number;
  title: string;
  /** ラベルの表示幅（帯軸の分）。同じ行の次のスパンの開始までに収まるよう制限する */
  widthMin: number;
  /** ストリップの行（0=上、1=下） */
  lane: number;
}

export interface SheetRow {
  date: string;
  /** 「12月7日」 */
  mdLabel: string;
  dow: string;
  /** 締切のもの（課題の提出列に出す） */
  deadlines: string;
  minutes: number;
  reflection: string;
  memo: string;
  /** 起床の帯軸位置（分）。無ければ null */
  wakeMin: number | null;
  /** 就寝の帯軸位置（分）。無ければ null */
  sleepMin: number | null;
  /** 背景スパン（生活カレンダー全件、軸座標、元のイベント単位） */
  life: BandLifeSpan[];
  /** 背景の塗り区間（life を行ごとに和集合にマージ済み） */
  lifeBg: BandLifeFill[];
  /** 切り替わりの境界位置（行ごと。元のスパンの開始・終了、帯軸の分、重複なし） */
  lifeEdges: { min: number; lane: number }[];
  /** 予定名ラベル（life から生成、行割り当て済み） */
  lifeLabels: BandLifeLabel[];
  /** ストリップの行数（1 または 2） */
  lifeLanes: number;
  sessions: BandSession[];
  tasksDone: number;
  tasksTotal: number;
}

/** ○△× の自己評価マーク（Phase 26） */
export const MARKS = ['○', '△', '×'];

/** 分 → 様式の学習時間表記（例: 2.5）。様式は「（ ◯ ）時間」に数だけを入れる */
export function fmtSheetHours(min: number): string {
  return (min / 60).toFixed(1);
}

/** "6:30" / "06:30" → 帯軸位置（AM3:00=0 の分）。解釈できなければ null */
function axisMinFromTimeText(text: string): number | null {
  const m = String(text || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return ((mins - 180) % 1440 + 1440) % 1440;
}

const LIFE_LABEL_BOX_MIN = 195; // 予定名ラベルの最大幅（帯軸の分換算、約120px）

/**
 * 背景スパンの塗り区間を和集合にマージする。重なる・接するスパンを
 * 1区間にまとめ、半透明の塗りが重なって濃くなるのを防ぐ（Phase 23）。
 */
/**
 * Phase 49（ユーザー指示 2026-12-09）: 予定が重なる時はストリップを
 * 2行にし、重なった予定を上下の行に分けて表示する。段割りは開始順の
 * 貪欲法（空いている段へ、両方塞がっていたら早く終わる段へ）。
 * 先生用ページ（Worker の tpAssignLifeLanes）と同一仕様。
 */
function assignLifeLanes(spans: BandLifeSpan[]): (BandLifeSpan & { lane: number })[] {
  const sorted = [...spans].sort(
    (a, b) => a.startMin - b.startMin || a.endMin - b.endMin
  );
  const laneEnds: number[] = [];
  return sorted.map((s) => {
    let lane = laneEnds.findIndex((end) => end <= s.startMin);
    if (lane < 0) {
      if (laneEnds.length < 2) lane = laneEnds.length;
      else lane = laneEnds[0] <= laneEnds[1] ? 0 : 1;
    }
    laneEnds[lane] = Math.max(laneEnds[lane] || 0, s.endMin);
    return { ...s, lane };
  });
}

function mergeLifeSpans(spans: (BandLifeSpan & { lane: number })[]): BandLifeFill[] {
  const sorted = [...spans].sort(
    (a, b) => a.startMin - b.startMin || a.endMin - b.endMin
  );
  const out: BandLifeFill[] = [];
  for (const s of sorted) {
    const last = [...out].reverse().find((o) => o.lane === s.lane);
    if (last && s.startMin <= last.endMin) {
      if (s.endMin > last.endMin) last.endMin = s.endMin;
    } else {
      out.push({ startMin: s.startMin, endMin: s.endMin, lane: s.lane });
    }
  }
  return out;
}

/** 元のスパンの開始・終了から境界位置の一覧を行ごとに作る（帯の両端は除く） */
function lifeEdgeMinutes(spans: (BandLifeSpan & { lane: number })[]): { min: number; lane: number }[] {
  const seen = new Set<string>();
  const out: { min: number; lane: number }[] = [];
  for (const s of spans) {
    for (const min of [s.startMin, s.endMin]) {
      if (min <= 0 || min >= 1440) continue;
      const key = `${s.lane}:${min}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ min, lane: s.lane });
    }
  }
  return out.sort((a, b) => a.min - b.min);
}

/** ●（就寝）と尻尾ラベルの重なりを避けるため、ラベルを ● の後ろへずらす量 */
const MARKER_CLEAR_MIN = 26;

/**
 * 予定名ラベルを組み立てる（Phase 24、ユーザー指示 2026-12-05。
 * Phase 25 で睡眠の出し方を改訂）。
 * - 全ラベルを帯上部の固定1段に並べる（旧: 2段に振り分け）。
 * - 各ラベルはスパンの開始位置に置き、幅は「次のスパンの開始」までに
 *   制限する（長い名前はその幅で末尾「…」に省略される）。
 * - 睡眠は軸をまたぐため1行に2区間（朝の区間=軸の先頭 / 尻尾の区間=
 *   軸の末尾）現れる。名前は両方の区間に出す（Phase 25、ユーザー指示
 *   2026-12-05 14:19「睡眠は朝夜くれよ」。Phase 24 の「朝の区間のみ」
 *   はユーザー決定で撤回 — 戻さないこと）。ただし尻尾区間では ●
 *   （就寝）が区間の開始付近に来るとラベルと重なるため、その場合は
 *   ラベルを ● のすぐ後ろへずらして「● 睡眠」と読める並びにする。
 */
function assignLifeLabels(
  spans: (BandLifeSpan & { lane: number })[],
  sleepMin: number | null
): BandLifeLabel[] {
  const sorted = [...spans].sort(
    (a, b) => a.startMin - b.startMin || a.endMin - b.endMin
  );
  return sorted.map((s) => {
    let startMin = s.startMin;
    if (
      s.sleep &&
      s.endMin >= 1440 &&
      s.startMin > 0 &&
      sleepMin != null &&
      sleepMin >= s.startMin - 30
    ) {
      startMin = Math.min(
        Math.max(s.startMin, sleepMin + MARKER_CLEAR_MIN),
        1440 - 30
      );
    }
    const next = sorted.find((o) => o.lane === s.lane && o.startMin > s.startMin);
    const limit = next ? next.startMin : 1440;
    const widthMin = Math.max(
      1,
      Math.min(LIFE_LABEL_BOX_MIN, limit - startMin, 1440 - startMin)
    );
    return { startMin, title: s.title, widthMin, lane: s.lane };
  });
}

/**
 * 1日分の行を組み立てる。
 * - 課題の提出（締切のもの）: 学習記録DBの保存値を優先し、
 *   空ならタスクDB（/api/month）から導出する。○△× は自己評価
 *   （評価プロパティ、Phase 26）がある場合のみ表示し、無い日は空欄
 *   （自動判定フォールバックは 2026-12-05 のユーザー決定で廃止）。
 * - 起床 / 就寝 / 振り返りメモ: DB の保存値のみ（他に源が無い）。
 *   DB の「部活動・習い事などの予定」は列自体を置かないため読まない。
 * - 帯のセッション: Worker が返す sessions（タイマー記録）を帯軸座標へ変換。
 *   計測中（end=null）は描画時刻を終了とする。帯窓（AM3:00〜翌AM3:00）の
 *   外にはみ出す分はクランプする。
 */
export function buildSheetRows(
  from: string,
  to: string,
  sheetDays: RecordSheetDay[],
  statsByDate: Map<string, StatsDay>,
  monthTasks: DashTask[],
  monthKadai: DashTask[]
): SheetRow[] {
  const byDate = new Map(sheetDays.map((d) => [d.date, d]));
  const rows: SheetRow[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const sd = byDate.get(d);
    const dt = parseYmd(d);
    const dayTasks = monthTasks.filter((t) => t.date === d);

    let deadlines = (sd?.deadlines || '').trim();
    if (!deadlines) {
      const due = [...monthTasks, ...monthKadai].filter(
        (t) => (t.due || '').slice(0, 10) === d
      );
      deadlines = [...new Set(due.map((t) => t.title))].join('、');
    }
    // ○△× の決定: 自己評価（DB の「評価」）がある場合のみマークを出す。
    // 自動判定フォールバックは廃止（ユーザー決定 2026-12-05 16:03:
    // 課題は入れ替え・移動が多く、タスク完了率はその日の出来を表さない）。
    // 保存済み振り返りテキストもマークとしては扱わない。
    const storedEval = (sd?.eval || '').trim();
    const reflection = MARKS.includes(storedEval) ? storedEval : '';

    const windowStart = Date.parse(`${d}T03:00:00+09:00`);
    // 背景スパン（計画カレンダー＝生活カレンダーの全イベント）: 帯窓との
    // 重なりを軸座標へ変換し、軸端でクランプする（睡眠は前日の帯の末尾と
    // 当日の帯の先頭の両方に載るため、●→▲ が背景でつながる）。
    const life: BandLifeSpan[] = [];
    for (const s of sd?.lifeSpans || []) {
      const sMs = Date.parse(s.start);
      const eMs = Date.parse(s.end);
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs)) continue;
      const startMin = Math.max(0, Math.min(1440, (sMs - windowStart) / 60000));
      const endMin = Math.max(0, Math.min(1440, (eMs - windowStart) / 60000));
      if (endMin - startMin < 1) continue;
      const title = (s.title || '').trim();
      // 睡眠の識別は Worker の sleep フラグが正。古い応答向けにタイトルでも補う
      life.push({ startMin, endMin, title, sleep: !!s.sleep || title === '睡眠' });
    }
    const rawSessions: BandSession[] = [];
    for (const s of sd?.sessions || []) {
      const startMs = Date.parse(s.start);
      if (!Number.isFinite(startMs)) continue;
      const endMs = s.end ? Date.parse(s.end) : Date.now();
      if (!Number.isFinite(endMs)) continue;
      const startMin = Math.max(
        0,
        Math.min(1440, (startMs - windowStart) / 60000)
      );
      const endMin = Math.max(0, Math.min(1440, (endMs - windowStart) / 60000));
      if (endMin - startMin < 1) continue;
      const mat = (s.mat || '').trim();
      const name = (s.name || '').trim();
      // 記録一覧（recordLabel）と同じ規則: 「教材 | 内容」。
      // 内容が教材名で始まる場合は二重表記を避けて内容のみ、
      // 内容が無い記録は教材名のみにフォールバックする。
      const label =
        mat && name && !name.startsWith(mat)
          ? `${mat} | ${name}`
          : name || mat || '学習';
      rawSessions.push({
        startMin,
        endMin,
        label,
        subject: s.subject ? String(s.subject) : null,
      });
    }

    const sleepMin = axisMinFromTimeText(sd?.sleep || '');
    const lanedLife = assignLifeLanes(life);
    rows.push({
      date: d,
      mdLabel: `${dt.getMonth() + 1}月${dt.getDate()}日`,
      dow: (sd?.dow || '').trim() || WEEK[dt.getDay()],
      deadlines,
      minutes: statsByDate.get(d)?.total || 0,
      reflection,
      memo: (sd?.memo || '').trim(),
      wakeMin: axisMinFromTimeText(sd?.wake || ''),
      sleepMin,
      life,
      lifeBg: mergeLifeSpans(lanedLife),
      lifeEdges: lifeEdgeMinutes(lanedLife),
      lifeLabels: assignLifeLabels(lanedLife, sleepMin),
      lifeLanes: lanedLife.reduce((m, s) => Math.max(m, s.lane + 1), 1),
      sessions: rawSessions.sort((a, b) => a.startMin - b.startMin),
      tasksDone: dayTasks.filter((t) => t.done).length,
      tasksTotal: dayTasks.length,
    });
  }
  return rows;
}

/* ---------------- 帯（1日の記録） ----------------
   Phase 40（ユーザー決定 2026-12-06）: 矢印を廃止して角丸バーにし、
   描画機構も react-native-svg をやめて絶対配置 View のみにした。
   全要素（生活スパン・目盛り・時刻数字・▲/●・バー・ラベル・補助線）の
   横位置は単一のスケール関数 PCT（分 → %）で決める: 要素の端は % の
   計算が置いた場所そのものになり、viewBox 拡縮もマーカーのアンカーも
   介在しない。縦位置だけ設計 px で持つ。
   Phase 41（ユーザー指示 2026-12-06）: 帯の縦構成を作り替えた。
   上から「記録ラベルの段 → 記録バー → 時間軸＋目盛り＋時刻数字 →
   予定ストリップ（小さめ）」。バーは細く（7→4px）・無彩色（科目色は
   廃止。科目解決のコード自体は残す）・角丸は小さく（半円→2px）。
   補助線は開始位置だけ（終了は廃止）で、ラベル段からバーまで引く。
   記録ラベルは小さく（7→6.5px）し、省略の上限も厳しくした
   （maxWidth 150→100px）。予定（生活スパン）の塗り・境界線・名前と
   ▲起床/●就寝は、軸の下のコンパクトなストリップの中に収める。
   バーの左端 = 開始・右端 = 終了ちょうど。ラベルは黒で、開始端
   アンカー＋実測幅で重なる分だけ段ずらし（Phase 39 の配置規則を
   維持、帯の自然高さは段数分伸びる）。
   Phase 50: 帯はセルの高さいっぱいに広がり、時間軸と予定ストリップは
   下端に固定する。行が高くなった分（右列の振り返りが長い等）は記録
   ラベル段の上の余白として吸収され、時間軸・予定ストリップの位置と
   高さは変わらない。
   先生用ページ（Worker の tpBandHtml）と同一仕様。 */
const BAND_W_PX = 954; // 帯の設計幅（ラベル幅の px 見積もり専用。配置は %）。
// 実測: シート 1344 − 左右パディング 72 − 表の枠 − 列幅合計 298 − セルの
// パディング 16 ≒ 954（Phase 39 の viewBox 幅 1027 は実セル幅ではない）
const PCT = (min: number) => `${(min / 1440) * 100}%`; // 分 → %（単一スケール）
const X = (min: number) => (min / 1440) * BAND_W_PX; // 分 → 設計 px（見積もり専用）
const SESS_LABEL_FONT = 6.5; // セッションラベルのフォント（Phase 41: 7 → 6.5 に縮小）
const SESS_LABEL_LH = 8.5; // セッションラベルの行高
const LANE_STEP = 10; // ラベル段の間隔（6.5px の行ボックス 1.46em より大きく取る）
const LANE_GAP = 6; // 同じ段で前ラベルとの間に空ける横の余白（設計 px）
const SESS_LABEL_MAX_PX = 100; // ラベル View の maxWidth（Text が末尾「…」で省略。Phase 41: 150 → 100）
const BAR_H = 4; // バーの高さ（Phase 41: 7 → 4 に細く。角丸 2px・無彩色）
const LABEL_TOP0 = 1; // 最上段ラベルの top（帯の上端）
const STRIP_H = 12; // 予定ストリップ（軸＋時刻数字の下）の高さ（小さめ）
const GUIDE_COLOR = 'rgba(100, 116, 139, 0.45)'; // 補助線（軸 1.4px より細い 1px・薄グレー）

const TICKS = [...Array(24)].map((_, i) => {
  const h = 3 + i; // 3..26（24 = 翌0時、26 = 翌2時、軸の終端は翌3時）
  // 24時間表記（ユーザー指示 2026-12-05）: 3,4,…,23,0,1,2
  return { i, label: String(h % 24), hour: h };
});
/** 30分ごとの補助目盛り（ユーザー指示 2026-12-05、短いティック） */
const SUBTICKS = [...Array(24)].map((_, i) => i * 60 + 30);

// 表示幅の見積もり（全角=fontPx・半角=0.55×fontPx）。ラベルの衝突判定に使う。
function textWidthPx(text: string, fontPx: number): number {
  let total = 0;
  for (const ch of [...String(text)])
    total += (ch.codePointAt(0) || 0) > 0xff ? fontPx : fontPx * 0.55;
  return total;
}

function DayBand({ row }: { row: SheetRow }) {
  const ink = INK;
  // ラベルの段割り当て（Phase 39 の規則を維持・先生用ページと同一）。
  // 開始端アンカーで、実測幅で重なるラベルだけを上の段へ逃がす。
  // 段割り当ての計算だけ設計 px で行い、実際の配置は全て % で出す。
  const placed = row.sessions.map((s) => ({
    s,
    x: X(s.startMin),
    w: Math.min(textWidthPx(s.label, SESS_LABEL_FONT), SESS_LABEL_MAX_PX),
    lane: 0,
  }));
  const laneEnds: number[] = [];
  for (const p of [...placed].sort((a, b) => a.x - b.x)) {
    let k = 0;
    while (k < laneEnds.length && p.x < laneEnds[k] + LANE_GAP) k++;
    p.lane = k;
    laneEnds[k] = p.x + p.w;
  }
  const maxLane = Math.max(0, laneEnds.length - 1);
  // 縦レイアウト（Phase 41）: 記録ラベル段（最上段 top = LABEL_TOP0、
  // 段0が最下段）→ 記録バー（軸のすぐ上）→ 時間軸＋目盛り＋時刻数字 →
  // 予定ストリップ（塗り・予定名・▲●）。段が増えるとバー以下が下がり、
  // 帯の高さが伸びる。
  // Phase 50: 帯はセルの高さいっぱいに広がり、時間軸と予定ストリップは
  // 帯の下端に固定する。右列の振り返りが長くて行が高くなった分は、
  // 記録ラベル段の上の余白（dy）として吸収され、時間軸・予定ストリップ
  // の位置と高さは変わらない（記録バーは軸のすぐ上に付いて下端側へ寄る）。
  const [availH, setAvailH] = React.useState(0);
  const naturalStripTop =
    LABEL_TOP0 + maxLane * LANE_STEP + SESS_LABEL_LH + 2 + BAR_H + 2 + 18;
  const stripRowH = row.lifeLanes > 1 ? 10.5 : STRIP_H; // 2行の時は1行10.5px
  const stripH = stripRowH * row.lifeLanes;
  const naturalH = naturalStripTop + stripH;
  const dy = Math.max(0, availH - naturalH);
  const labelTop = (lane: number) =>
    LABEL_TOP0 + (maxLane - lane) * LANE_STEP + dy;
  const barTop = labelTop(0) + SESS_LABEL_LH + 2;
  const barBottom = barTop + BAR_H;
  const axisY = barBottom + 2; // 軸の中心（バーは軸のすぐ上）
  const hourTop = axisY + 5; // 時刻数字（目盛りの下）
  const stripTop = axisY + 18; // 予定ストリップ（時刻数字の下）
  const lifeTop = (lane: number) => stripTop + lane * stripRowH + 1.5;
  const markTop = stripTop + 0.5; // ▲● は1行目の予定名の中心と揃える
  return (
    <View
      testID={`band-${row.date}`}
      // minHeight で帯の自然高さを保証し、行の高さがそれ未満に潰れない
      // ようにする（flex: 1 でセルの高さいっぱいに広がる）
      style={[styles.band, { minHeight: naturalH }]}
      onLayout={(e) => setAvailH(e.nativeEvent.layout.height)}
    >
      {/* 予定ストリップの背景（生活カレンダー全件）: 軸の下のストリップ内
          だけに薄く敷く（Phase 41。以前は帯全体）。塗りは和集合に
          マージ済みの区間なので、重なった部分だけ濃くなることはなく、
          同じ薄さになる（Phase 23） */}
      {row.lifeBg.map((s, i) => (
        <View
          key={`life${i}`}
          testID={`band-life-${row.date}-${i}`}
          style={{
            position: 'absolute',
            top: stripTop + s.lane * stripRowH,
            height: stripRowH,
            left: PCT(s.startMin),
            width: PCT(s.endMin - s.startMin),
            backgroundColor: 'rgba(100, 116, 139, 0.10)',
          }}
        />
      ))}
      {/* 切り替わりの境界（元のスパンの開始・終了に細い縦線を控えめに。
          塗りの均一さは保ったまま、どこで予定が切り替わるかだけ示す） */}
      {row.lifeEdges.map((e, i) => (
        <View
          key={`edge${i}`}
          testID={`band-life-edge-${row.date}-${i}`}
          style={{
            position: 'absolute',
            top: stripTop + e.lane * stripRowH,
            height: stripRowH,
            left: PCT(e.min),
            marginLeft: -0.5,
            width: 1,
            backgroundColor: 'rgba(100, 116, 139, 0.32)',
          }}
        />
      ))}
      {/* 補助線: セッションの開始位置だけに、自分のラベル段の上端から
          バーの下端まで引く（Phase 41: 終了側は廃止） */}
      {placed.map((p, i) => (
        <View
          key={`gs${i}`}
          testID={`band-guide-${row.date}-${i}-s`}
          style={{
            position: 'absolute',
            left: PCT(p.s.startMin),
            marginLeft: -0.5,
            width: 1,
            top: labelTop(p.lane),
            height: barBottom - labelTop(p.lane),
            backgroundColor: GUIDE_COLOR,
          }}
        />
      ))}
      {/* 軸（記録の下）と目盛り（軸から下へ） */}
      <View
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: axisY - 0.7,
          height: 1.4,
          backgroundColor: ink,
        }}
      />
      {TICKS.map((t) => (
        <View
          key={`tick${t.i}`}
          testID={`band-tickline-${row.date}-${t.i}`}
          style={{
            position: 'absolute',
            left: PCT(t.i * 60),
            marginLeft: -0.5,
            width: 1,
            top: axisY,
            height: 5,
            backgroundColor: ink,
          }}
        />
      ))}
      <View
        style={{
          position: 'absolute',
          left: '100%',
          marginLeft: -0.5,
          width: 1,
          top: axisY,
          height: 5,
          backgroundColor: ink,
        }}
      />
      {/* 30分ごとの補助目盛り（短いティック） */}
      {SUBTICKS.map((min, i) => (
        <View
          key={`sub${i}`}
          testID={`band-subtick-${row.date}-${i}`}
          style={{
            position: 'absolute',
            left: PCT(min),
            marginLeft: -0.5,
            width: 1,
            top: axisY,
            height: 3,
            backgroundColor: ink,
          }}
        />
      ))}
      {/* 学習セッション: 無彩色の細いバー（軸のすぐ上、
          左端=開始・右端=終了。Phase 41: 科目色は廃止） */}
      {row.sessions.map((s, i) => (
        <View
          key={`bar${i}`}
          testID={`band-sess-${row.date}-${i}`}
          style={{
            position: 'absolute',
            left: PCT(s.startMin),
            width: PCT(s.endMin - s.startMin),
            top: barTop,
            height: BAR_H,
            borderRadius: 2,
            backgroundColor: ink,
          }}
        />
      ))}
      {/* 予定名（元のスパンごと、ストリップ内の固定1段に小さく薄く出す —
          Phase 23 で導入、Phase 24 で1段固定、Phase 25 で睡眠は
          朝・尻尾の両区間に出すよう改訂。Phase 41 で軸の下の
          コンパクトなストリップ内へ） */}
      {row.lifeLabels.map((l, i) => (
        <Text
          key={`ll${i}`}
          testID={`band-life-label-${row.date}-${i}`}
          numberOfLines={1}
          style={{
            position: 'absolute',
            left: PCT(l.startMin),
            width: PCT(l.widthMin),
            top: lifeTop(l.lane),
            fontSize: 7,
            lineHeight: 9,
            fontWeight: '600',
            color: '#64748B',
          }}
        >
          {l.title}
        </Text>
      ))}
      {/* 起床▲ / 就寝●（予定名と同じストリップ内に置く — Phase 25。
          マークと名前が1行に読めるようにする） */}
      {row.wakeMin != null && (
        <Text
          testID={`band-wake-${row.date}`}
          style={{
            position: 'absolute',
            left: PCT(row.wakeMin),
            width: 24,
            marginLeft: -12,
            top: markTop,
            fontSize: 11,
            lineHeight: 11,
            color: ink,
            textAlign: 'center',
          }}
        >
          ▲
        </Text>
      )}
      {row.sleepMin != null && (
        <Text
          testID={`band-sleep-${row.date}`}
          style={{
            position: 'absolute',
            left: PCT(row.sleepMin),
            width: 24,
            marginLeft: -12,
            top: markTop,
            fontSize: 11,
            lineHeight: 11,
            color: ink,
            textAlign: 'center',
          }}
        >
          ●
        </Text>
      )}
      {/* 時刻の数字（目盛りの下・中央揃え。Phase 41: 軸とまとめて下へ） */}
      {TICKS.map((t) => (
        <Text
          key={`hour${t.i}`}
          testID={`band-tick-${row.date}-${t.i}`}
          style={{
            position: 'absolute',
            top: hourTop,
            left: PCT(t.i * 60),
            width: 36,
            marginLeft: -18,
            textAlign: 'center',
            fontSize: 9.5,
            lineHeight: 11,
            fontWeight:
              t.hour === 3 || t.hour === 12 || t.hour === 24 ? '700' : '400',
            color: ink,
          }}
        >
          {t.label}
        </Text>
      ))}
      {/* 学習セッションのラベル: 自分のバーの開始端の真上（段が上がった
          場合はその段の高さ）。黒・6.5px（Phase 41 で縮小） */}
      {row.sessions.map((s, i) => (
        <Text
          key={`sl${i}`}
          testID={`band-sess-label-${row.date}-${i}`}
          numberOfLines={1}
          style={{
            position: 'absolute',
            left: PCT(s.startMin),
            top: labelTop(placed[i].lane),
            maxWidth: SESS_LABEL_MAX_PX,
            fontSize: SESS_LABEL_FONT,
            lineHeight: SESS_LABEL_LH,
            color: ink,
          }}
        >
          {s.label}
        </Text>
      ))}
    </View>
  );
}
/* ---------------- ○△×（該当を丸で囲む） ---------------- */

function EvalMarks({
  value,
  date,
  big,
}: {
  value: string;
  /** テスト用 testID の接尾辞（日付 or 'week'） */
  date: string;
  big?: boolean;
}) {
  const marks: { ch: string; id: string }[] = [
    { ch: '○', id: 'o' },
    { ch: '△', id: 't' },
    { ch: '×', id: 'x' },
  ];
  return (
    <View style={styles.marksRow}>
      {marks.map((m) => (
        <View
          key={m.id}
          testID={`refl-${date}-${m.id}`}
          style={[
            big ? styles.markWrapBig : styles.markWrap,
            value === m.ch && styles.markSelected,
          ]}
        >
          <Text style={big ? styles.markTextBig : styles.markText}>
            {m.ch}
          </Text>
        </View>
      ))}
    </View>
  );
}

/* ---------------- シート本体 ---------------- */

export const SHEET_WIDTH = 1344; // Phase 39: 1280 → 1344（帯の拡大分）

/**
 * 1日分の行（Phase 50）。
 * 振り返りは帯の右側の列で全文表示する。振り返りが長いと行の高さが
 * 伸びるが、帯の内部では時間軸と予定ストリップが下端に固定され、
 * 伸びた分は記録ラベル段の上の余白として吸収される（DayBand 参照）。
 * 帯側のセルは行の高さいっぱいに伸び、帯がその高さを受け取る。
 */
function DayRow({ r }: { r: SheetRow }) {
  return (
    <View style={styles.tr}>
      <View style={[styles.td, styles.cDate, styles.tdFirst]}>
        <Text style={styles.dateText}>{r.mdLabel}</Text>
      </View>
      <View style={[styles.td, styles.cDow]}>
        <Text style={styles.dowText}>{r.dow}</Text>
      </View>
      <View testID={`deadlines-${r.date}`} style={[styles.td, styles.cDue]}>
        <Text style={styles.dueText}>{r.deadlines}</Text>
      </View>
      <View style={[styles.td, styles.cBand, styles.bandCell]}>
        <DayBand row={r} />
      </View>
      <View
        testID={`refl-${r.date}`}
        style={[styles.td, styles.cRefl, styles.reflCell]}
      >
        <Text style={styles.hoursText}>
          学習時間（{fmtSheetHours(r.minutes)}）時間
        </Text>
        <EvalMarks value={r.reflection} date={r.date} />
        {r.memo ? <Text style={styles.memoText}>{r.memo}</Text> : null}
      </View>
    </View>
  );
}

export function RecordSheetView({
  weekly,
  rows,
  week,
}: {
  /** 週様式（期間表示が範囲）か */
  weekly: boolean;
  rows: SheetRow[];
  /** 週間記録DBのその週の保存値（目標・目標学習時間・週の振り返り）。
   * 無い週は null で、3欄は空欄になる */
  week?: RecordSheetWeek | null;
}) {
  const totalMin = rows.reduce((a, r) => a + r.minutes, 0);
  // 週の○△×: 自己評価（週間記録DBの「評価」）がある場合のみ表示し、
  // 無ければ空欄。自動判定フォールバックは廃止（ユーザー決定
  // 2026-12-05 16:03 — 課題の入れ替え・移動が多く、週のタスク完了率は
  // その週の出来を表さないため。日の評価と同じ扱い）。
  const storedWeekEval = (week?.eval || '').trim();
  const weekEval = MARKS.includes(storedWeekEval) ? storedWeekEval : '';
  const first = rows[0];
  const last = rows[rows.length - 1];
  const period = first
    ? weekly && last && last !== first
      ? `${first.mdLabel}（${first.dow}）〜${last.mdLabel}（${last.dow}）`
      : `${first.mdLabel}（${first.dow}）`
    : '';
  return (
    <View style={styles.sheet}>
      {/* 見出し（「組・番・名前」欄はユーザー指示で置かない） */}
      <View style={styles.titleRow}>
        <View style={styles.titleLeft}>
          <Text style={styles.title}>学習記録表</Text>
          <Text style={styles.period}>{period}</Text>
        </View>
      </View>
      {/* 1週間の目標（週間記録DBの保存値。無ければ空欄） */}
      <View style={styles.goalRow}>
        <Text style={styles.goalLabel}>■1週間の目標</Text>
        <View style={styles.goalBox} testID="sheet-week-goal">
          {week?.goal ? (
            <Text style={styles.goalText}>{week.goal}</Text>
          ) : null}
        </View>
        <Text style={[styles.goalLabel, { marginLeft: 18 }]}>
          ■1週間の目標学習時間
        </Text>
        <View style={styles.goalBoxSmall} testID="sheet-week-target">
          <Text style={styles.goalBoxSuffix}>
            {week?.targetHours != null ? `${week.targetHours} ` : ''}
            時間
          </Text>
        </View>
      </View>

      {/* 表 */}
      <View style={styles.table}>
        <View style={[styles.tr, styles.trHead]}>
          <View style={[styles.td, styles.cDate, styles.tdFirst]}>
            <Text style={styles.thText}>月日・行事</Text>
          </View>
          <View style={[styles.td, styles.cDow]}>
            <Text style={styles.thText}>曜</Text>
          </View>
          <View style={[styles.td, styles.cDue]}>
            <Text style={styles.thText}>課題の提出</Text>
          </View>
          <View style={[styles.td, styles.cBand]}>
            <Text style={styles.thText}>
              1日の記録（起床時間：▲ 就寝時間：● 自宅学習時間：←→）
            </Text>
          </View>
          <View style={[styles.td, styles.cRefl]}>
            <Text style={styles.thText}>1日の振り返り</Text>
          </View>
        </View>

        {rows.map((r) => (
          <DayRow key={r.date} r={r} />
        ))}

        {/* フッター（担任コメント欄・担任印はユーザー指示で置かない） */}
        <View style={[styles.tr, styles.trFoot]}>
          <View
            testID="sheet-week-reflection"
            style={[styles.td, styles.footReview, styles.tdFirst]}
          >
            <Text style={styles.footLabel}>★1週間の振り返り</Text>
            {week?.reflection ? (
              <Text style={styles.footReviewText}>{week.reflection}</Text>
            ) : null}
          </View>
          <View style={[styles.td, styles.footTotal]}>
            <Text style={styles.footTotalLabel}>■1週間の合計学習時間</Text>
            <Text style={styles.hoursText}>
              （ {fmtSheetHours(totalMin)} ）時間
            </Text>
            <EvalMarks value={weekEval} date="week" />
          </View>
        </View>
      </View>
    </View>
  );
}

const INK = '#141820';
const LINE = '#9AA7B8';
const HEAD_BG = '#D7F0C8';
// 帯の高さはセルの高さに追従する（Phase 50: 時間軸・予定ストリップは
// 下端固定、記録ラベル段の上の余白だけが伸縮する。DayBand 参照）

const styles = StyleSheet.create({
  sheet: {
    width: SHEET_WIDTH,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 36,
    paddingVertical: 30,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  titleLeft: { flexDirection: 'row', alignItems: 'baseline', gap: 22 },
  title: { fontSize: 27, fontWeight: '700', color: INK, letterSpacing: 5 },
  period: { fontSize: 13.5, color: INK },
  goalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
  },
  goalLabel: { fontSize: 14.5, fontWeight: '700', color: INK },
  goalBox: {
    flex: 1,
    height: 42,
    borderWidth: 1.4,
    borderColor: INK,
    marginLeft: 12,
  },
  goalBoxSmall: {
    width: 118,
    height: 42,
    borderWidth: 1.4,
    borderColor: INK,
    marginLeft: 10,
    justifyContent: 'flex-end',
    alignItems: 'flex-end',
    paddingRight: 8,
    paddingBottom: 5,
  },
  goalBoxSuffix: { fontSize: 12.5, color: INK },
  goalText: {
    fontSize: 13,
    color: INK,
    paddingHorizontal: 10,
    paddingVertical: 10,
  },
  table: { borderWidth: 2, borderColor: INK },
  tr: {
    flexDirection: 'row',
    borderTopWidth: 1.6,
    borderTopColor: INK,
    minHeight: 40,
  },
  trHead: { backgroundColor: HEAD_BG, borderTopWidth: 0, minHeight: 34 },
  trFoot: { minHeight: 80 },
  /* 振り返りセル: 上下パディングはコンパクト化で 6 → 4（Phase 50） */
  reflCell: { paddingVertical: 4 },
  td: {
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderLeftWidth: 0.8,
    borderLeftColor: LINE,
    justifyContent: 'flex-start',
  },
  tdFirst: { borderLeftWidth: 0 },
  cDate: { width: 70 },
  cDow: { width: 24, alignItems: 'center' },
  cDue: { width: 96 },
  cBand: { flex: 1 },
  cRefl: { width: 108 },
  thText: { fontSize: 11, fontWeight: '700', color: INK, textAlign: 'center' },
  dateText: { fontSize: 12.5, color: INK, textAlign: 'center' },
  dueText: {
    fontSize: 10,
    lineHeight: 14.5,
    color: INK,
    textAlign: 'center',
  },
  dowText: { fontSize: 13, color: INK },
  bandCell: { paddingHorizontal: 8, paddingVertical: 4 },
  // Phase 50: 振り返り欄のコンパクト化（全文表示は維持し、文字・余白を絞る）
  hoursText: { fontSize: 10, lineHeight: 12, color: INK, textAlign: 'center' },
  memoText: { fontSize: 8, lineHeight: 10.5, color: INK, marginTop: 2 },
  marksRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    marginTop: 2,
  },
  markWrap: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  markWrapBig: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  markSelected: { borderColor: INK },
  markText: { fontSize: 13, color: INK, lineHeight: 15 },
  markTextBig: { fontSize: 13, color: INK, lineHeight: 15 },
  // 担任欄を置かない分、振り返りを flex で広げ、合計欄も広めに取る
  footReview: { flex: 1, backgroundColor: HEAD_BG },
  footTotal: { width: 240 },
  footLabel: { fontSize: 11.5, fontWeight: '700', color: INK },
  footReviewText: { fontSize: 9, lineHeight: 12.5, color: INK, marginTop: 4 },
  footTotalLabel: { fontSize: 10.5, fontWeight: '700', color: INK },
  /* 帯（Phase 41: 中身は DayBand が絶対配置 View で描く。ここは外枠だけ。
     Phase 50: 高さはセルの高さいっぱい（flex: 1）で、DayBand が実測して
     時間軸・予定ストリップを下端に固定する） */
  band: { flex: 1, width: '100%', position: 'relative' },
});
