import { RECORD_SUBJECTS } from './subjects';

/**
 * 模試カルテの純ロジック（Worker /api/mock-exams の返却形状に一致）。
 * 画面（MockExamCard）とテストの両方から使う。通信は api.ts が担当する。
 */

export interface MockExamItem {
  id: string;
  /** 模試名（例: 東進 共通テスト本番レベル模試） */
  exam: string;
  /** 模試の種類（東進模試 / 共通テスト形式 / 進研模試 / その他） */
  kind: string;
  /** 実施日 "YYYY-MM-DD" */
  date: string;
  /** 科目（RECORD_SUBJECTS の値） */
  subject: string;
  /** 大問名。"合計" は科目合計の行 */
  question: string;
  /** 分野。その模試の公式カテゴリ名を保存する（共通軸への変換は対応表で行う）。未設定は "" */
  field: string;
  /** 配点 */
  max: number;
  /** 得点 */
  score: number;
  /** 失点率 0〜1（Worker が計算して返す。表示側でも lossRate() で再計算できる） */
  lossRate: number;
}

export interface MockExamInput {
  exam: string;
  /** 模試の種類（東進模試 / 共通テスト形式 / 進研模試 / その他） */
  kind?: string;
  date: string;
  subject: string;
  question: string;
  /** 分野（任意）。その模試の公式カテゴリ名。未設定は "" */
  field?: string;
  max: number;
  score: number;
}

/** 科目合計を表す大問名 */
export const TOTAL_QUESTION = '合計';

/** 分野未設定の行をまとめる表示名 */
export const UNCLASSIFIED_FIELD = '未分類';

/** 模試の種類の選択肢 */
export const MOCK_EXAM_KINDS = [
  '東進模試',
  '共通テスト形式',
  '進研模試',
  'その他',
] as const;

export type MockExamKind = (typeof MOCK_EXAM_KINDS)[number];

/**
 * 共通分野（科目×分野の共通軸）。
 *
 * 体系の出典: 共通軸は学習指導要領の内容項目・単元区分（文部科学省
 * 高等学校学習指導要領）。共通テストの大問構成も進研模試の大問もこの
 * 単元区分に準拠しており、東進模試の成績表「出題項目」（単元・ジャンル）
 * も同じ単元体系が土台のため、対応付けの基準になる。
 * - 英語: 大学入試センター 共通テスト英語R・Lの大問構成、
 *   学習指導要領 英語コミュニケーション・論理・表現
 * - 国語: 大学入試センター 共通テスト国語の大問構成
 * - 数学: 学習指導要領 数学I・A・II・B・Cの単元
 * - 日本史: 学習指導要領 日本史探究の内容項目、山川出版社 詳説日本史の章構成
 * - 情報: 学習指導要領 情報Iの内容項目
 * - 物理基礎: 学習指導要領 物理基礎の内容項目
 * - 化学基礎: 学習指導要領 化学基礎の内容項目
 * - 政治・経済: 学習指導要領 政治・経済の内容項目
 * - 副教科・学校・課題: 共通分野なし（自由入力のみ、共通表示は未分類扱い）
 */
export const COMMON_FIELDS: Record<string, string[]> = {
  英語: ['リスニング', '読解', '文法・語彙', '英作文'],
  国語: ['現代文（論理）', '現代文（文学）', '現代文（実用）', '古文', '漢文'],
  数学: [
    '数と式',
    '二次関数',
    '図形と計量',
    'データの分析',
    '場合の数と確率',
    '図形の性質',
    '数学と人間の活動',
    '図形と方程式',
    '三角関数',
    '指数・対数関数',
    '微分・積分',
    '数列',
    '統計的な推測',
    'ベクトル',
    '平面上の曲線と複素数平面',
  ],
  // 共通テスト「歴史総合，日本史探究」の大問構成そのまま（6大問）:
  // 第1問=歴史総合（25点）、第2問=テーマ史、第3〜6問=原始・古代/中世/近世/近現代。
  // 第6問は近現代で1大問のため、共通軸でも近代と現代は分けない
  // （東進模試の近代/現代の区別は対応表で近現代へ寄せ、詳細表示に残す）
  日本史: ['歴史総合', 'テーマ史', '原始・古代', '中世', '近世', '近現代'],
  情報: [
    '情報社会の問題解決',
    'コミュニケーションと情報デザイン',
    'コンピュータとプログラミング',
    '情報通信ネットワークとデータの活用',
  ],
  物理基礎: [
    '運動と力',
    '仕事とエネルギー',
    '熱',
    '波',
    '電気',
    'エネルギーの利用',
  ],
  化学基礎: [
    '物質の構成',
    '物質量・化学反応式',
    '酸・塩基',
    '酸化還元',
    '化学と人間生活',
  ],
  '政治・経済': ['政治', '経済', '国際'],
};

/** 科目の共通分野（共通分野が無い科目は空配列） */
export function commonFieldsForSubject(subject: string): string[] {
  return COMMON_FIELDS[subject] ?? [];
}

/**
 * 模試の種類ごとの公式カテゴリ→共通分野の対応表。
 * ここに無い種類・科目は恒等対応（公式カテゴリ＝共通分野）として扱う。
 * - 共通テスト形式: 英語のみ大問の型（素材タイプ）を公式カテゴリとして提示し、
 *   共通表示では読解に寄せる。他科目は共通分野をそのまま提示（大問構成準拠）
 * - 東進模試（出典: 東進模試成績表の出題項目）: 英語のみ名称が異なる
 * - 進研模試（大問構成は指導要領単元準拠）: 英語・国語のみ名称が異なる
 * - その他: 共通分野を提示（恒等）
 */
const OFFICIAL_FIELD_MAP: Record<
  string,
  Record<string, Record<string, string>>
> = {
  // 共通テスト形式（出典: 大学入試センター 共通テスト英語Rの大問構成。
  // 2025年度から大問8題で、各大問の素材タイプが定型化している）。
  // 入力は大問の型で選び、共通表示では読解に寄せる（型の区別は詳細表示に残る）。
  共通テスト形式: {
    英語: {
      '実用文・メッセージ': '読解',
      '調査・報告': '読解',
      物語: '読解',
      推敲: '読解',
      複数資料: '読解',
      説明文: '読解',
      意見文作成: '読解',
      // リスニングは大問の型3つ（第1問=短い発話、第2・3・6問=対話・議論、
      // 第4・5問=モノローグ・講義）。共通表示ではリスニングに寄せる
      'リスニング（短い発話）': 'リスニング',
      'リスニング（対話）': 'リスニング',
      'リスニング（説明・講義）': 'リスニング',
    },
  },
  東進模試: {
    英語: {
      長文読解: '読解',
      会話文: '読解',
      '文法・語法': '文法・語彙',
      英作文: '英作文',
      リスニング: 'リスニング',
    },
    // 一橋国語は現代文2問＋古文関連1問で、古文関連は現古融合文・明治文語文が
    // 変則的に出る。共通表示では古文に寄せ、型の区別は詳細表示に残す
    国語: {
      '現代文（論理）': '現代文（論理）',
      '現代文（文学）': '現代文（文学）',
      '現古融合・明治文語文': '古文',
      古文: '古文',
    },
    // 一橋日本史は論述で時代の区別が効くため入力は近代/現代を分け、
    // 共通表示では共通テストの大問構成に合わせて近現代へ寄せる
    日本史: {
      '原始・古代': '原始・古代',
      中世: '中世',
      近世: '近世',
      近代: '近現代',
      現代: '近現代',
    },
  },
  進研模試: {
    英語: {
      文法: '文法・語彙',
      長文読解: '読解',
      英作文: '英作文',
      リスニング: 'リスニング',
    },
    国語: {
      '現代文（評論）': '現代文（論理）',
      '現代文（随筆）': '現代文（文学）',
      古文: '古文',
      漢文: '漢文',
    },
  },
};

/**
 * 入力時に提示する公式カテゴリ（模試の種類×科目）。
 * 対応表がある種類・科目はその公式名、無ければ共通分野をそのまま提示する。
 * 共通分野が無い科目は空配列（自由入力のみ）。
 */
export function officialCategoriesFor(kind: string, subject: string): string[] {
  const map = OFFICIAL_FIELD_MAP[kind]?.[subject];
  if (map) return Object.keys(map);
  return commonFieldsForSubject(subject);
}

/**
 * 公式カテゴリ→共通分野への対応付け。
 * - 共通分野名と完全一致する値はその共通分野に寄せる（自由入力の恒等）
 * - 対応表にある値は対応先の共通分野を返す
 * - 対応表にない値（自由入力の未知語）は null（対応付けなし）
 */
export function mapField(
  kind: string,
  subject: string,
  field: string
): string | null {
  const f = field.trim();
  if (!f) return null;
  if (commonFieldsForSubject(subject).includes(f)) return f;
  const mapped = OFFICIAL_FIELD_MAP[kind]?.[subject]?.[f];
  return mapped ?? null;
}

/** 行の分野（未設定・欠落は ""） */
export function fieldOf(item: MockExamItem): string {
  return (item.field ?? '').trim();
}

/**
 * 行が共通表示で属する共通分野のバケット。
 * - 共通分野名: その分野
 * - "" : 未分類（field未設定。共通分野が無い科目は分野の有無によらず未分類扱い）
 * - null: 対応付けなし（共通表示に入れず、模試詳細表示にのみ出す）
 */
export function commonFieldBucket(item: MockExamItem): string | null {
  if (commonFieldsForSubject(item.subject).length === 0) return '';
  const f = fieldOf(item);
  if (!f) return '';
  return mapField(item.kind ?? 'その他', item.subject, f);
}

/** 対応付けのない記録の件数（共通表示に出ず詳細表示のみになる行） */
export function countUnmapped(items: MockExamItem[]): number {
  return items.filter((i) => commonFieldBucket(i) === null).length;
}

/** 失点率 0〜1。配点が 0 以下なら 0。得点が配点を超えても 0 未満にはしない */
export function lossRate(max: number, score: number): number {
  if (!Number.isFinite(max) || max <= 0) return 0;
  const s = Number.isFinite(score) ? score : 0;
  const r = (max - s) / max;
  return Math.min(1, Math.max(0, r));
}

/** 得点率 0〜1。配点が 0 以下なら 0 */
export function scoreRate(max: number, score: number): number {
  if (!Number.isFinite(max) || max <= 0) return 0;
  const s = Number.isFinite(score) ? score : 0;
  return Math.min(1, Math.max(0, s / max));
}

export interface SubjectGroup {
  subject: string;
  items: MockExamItem[];
  /** 科目の合計得点（二重計上を避けた集計） */
  totalScore: number;
  /** 科目の合計配点（二重計上を避けた集計） */
  totalMax: number;
  /** 科目の失点率 0〜1 */
  lossRate: number;
}

export interface ExamGroup {
  exam: string;
  /** 模試の種類（グループ内の行の kind） */
  kind: string;
  date: string;
  items: MockExamItem[];
  subjects: SubjectGroup[];
  /** 模試全体の合計得点（二重計上を避けた集計） */
  totalScore: number;
  /** 模試全体の合計配点（二重計上を避けた集計） */
  totalMax: number;
  /** 模試全体の得点率 0〜1 */
  scoreRate: number;
}

/**
 * 合計の集計に使う行だけを返す。
 * 同じ科目に大問行（question !== "合計"）がある場合、その科目の
 * 「合計」行は大問行の合算と二重になるため集計から外す。
 */
export function countableItems(items: MockExamItem[]): MockExamItem[] {
  // 二重計上の判定は模試×科目ごとに見る（別の模試の大問行で
  // この模試の合計行まで消さないため）
  const scopeOf = (i: MockExamItem) => `${i.date}\n${i.exam}\n${i.subject}`;
  const scopesWithQuestions = new Set(
    items.filter((i) => i.question !== TOTAL_QUESTION).map(scopeOf)
  );
  return items.filter(
    (i) => i.question !== TOTAL_QUESTION || !scopesWithQuestions.has(scopeOf(i))
  );
}

const questionCollator = new Intl.Collator('ja', { numeric: true });

function questionOrder(question: string): number {
  if (question === TOTAL_QUESTION) return Number.MAX_SAFE_INTEGER;
  const m = question.match(/\d+/);
  return m ? Number(m[0]) : 1000;
}

function compareQuestions(a: MockExamItem, b: MockExamItem): number {
  const d = questionOrder(a.question) - questionOrder(b.question);
  if (d !== 0) return d;
  return questionCollator.compare(a.question, b.question);
}

function subjectOrder(subject: string): number {
  const i = RECORD_SUBJECTS.indexOf(subject);
  return i >= 0 ? i : RECORD_SUBJECTS.length;
}

/**
 * 模試名＋日付でグループ化し、新しい順（日付降順）に並べる。
 * 各グループは科目別集計と模試全体の合計を持つ。
 */
export function groupByExam(items: MockExamItem[]): ExamGroup[] {
  const map = new Map<string, MockExamItem[]>();
  for (const item of items) {
    const key = `${item.date}\n${item.exam}`;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }

  const groups: ExamGroup[] = [];
  for (const list of map.values()) {
    const subjectMap = new Map<string, MockExamItem[]>();
    for (const item of list) {
      const s = subjectMap.get(item.subject);
      if (s) s.push(item);
      else subjectMap.set(item.subject, [item]);
    }
    const subjects: SubjectGroup[] = [...subjectMap.entries()]
      .map(([subject, sItems]) => {
        const sorted = [...sItems].sort(compareQuestions);
        const counted = countableItems(sorted);
        const totalMax = counted.reduce((a, i) => a + (i.max > 0 ? i.max : 0), 0);
        const totalScore = counted.reduce((a, i) => a + i.score, 0);
        return {
          subject,
          items: sorted,
          totalScore,
          totalMax,
          lossRate: lossRate(totalMax, totalScore),
        };
      })
      .sort((a, b) => {
        const d = subjectOrder(a.subject) - subjectOrder(b.subject);
        return d !== 0 ? d : questionCollator.compare(a.subject, b.subject);
      });

    const totalMax = subjects.reduce((a, s) => a + s.totalMax, 0);
    const totalScore = subjects.reduce((a, s) => a + s.totalScore, 0);
    groups.push({
      exam: list[0].exam,
      kind: list[0].kind ?? '',
      date: list[0].date,
      items: [...list],
      subjects,
      totalScore,
      totalMax,
      scoreRate: scoreRate(totalMax, totalScore),
    });
  }

  return groups.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return questionCollator.compare(a.exam, b.exam);
  });
}

/**
 * 失点率の高い順 TOP n（要注意）。
 * - 同じ科目に大問行がある場合、その科目の「合計」行は除外する（二重計上防止）
 * - 配点 0 以下の行は除外する
 * - 同率は配点の大きい順
 */
export function topWeak(items: MockExamItem[], n = 3): MockExamItem[] {
  return countableItems(items)
    .filter((i) => i.max > 0)
    .sort((a, b) => {
      const d = lossRate(b.max, b.score) - lossRate(a.max, a.score);
      if (d !== 0) return d;
      if (a.max !== b.max) return b.max - a.max;
      const s = questionCollator.compare(a.subject, b.subject);
      return s !== 0 ? s : compareQuestions(a, b);
    })
    .slice(0, Math.max(0, n));
}

/** 模試のキー（模試名＋日付）。buildMatrix / topWeakFields の識別子 */
export function examKey(exam: string, date: string): string {
  return `${date}\n${exam}`;
}

export interface FieldAggregate {
  subject: string;
  /** 共通分野名。未分類は "" */
  field: string;
  /** 共通分野に寄せられなかった行かではなく、未分類（field未設定等）か */
  isUnclassified: boolean;
  /** 表示名（未設定なら "未分類"） */
  label: string;
  items: MockExamItem[];
  /** 分野の合計配点（二重計上を避けた集計） */
  totalMax: number;
  /** 分野の合計得点（二重計上を避けた集計） */
  totalScore: number;
  /** 分野の失点率 0〜1（配点加重） */
  lossRate: number;
}

/**
 * 分野の失点率。渡された行の配点・得点を合計してから計算する
 * （行ごとの失点率の単純平均にはしない）。
 */
export function fieldLossRate(items: MockExamItem[]): number {
  const counted = countableItems(items);
  const totalMax = counted.reduce((a, i) => a + (i.max > 0 ? i.max : 0), 0);
  const totalScore = counted.reduce((a, i) => a + i.score, 0);
  return lossRate(totalMax, totalScore);
}

function fieldOrder(subject: string, field: string): number {
  if (!field) return Number.MAX_SAFE_INTEGER;
  const list = commonFieldsForSubject(subject);
  const i = list.indexOf(field);
  return i >= 0 ? i : list.length;
}

function compareFields(a: FieldAggregate, b: FieldAggregate): number {
  const s = subjectOrder(a.subject) - subjectOrder(b.subject);
  if (s !== 0) return s;
  const sc = questionCollator.compare(a.subject, b.subject);
  if (sc !== 0) return sc;
  const f = fieldOrder(a.subject, a.field) - fieldOrder(b.subject, b.field);
  if (f !== 0) return f;
  return questionCollator.compare(a.field, b.field);
}

/**
 * 科目×共通分野で集計する。各行の公式カテゴリは対応表で共通分野へ寄せる。
 * - field未設定の行は「未分類」として集約する（科目合計行もここ）
 * - 共通分野が無い科目（副教科・学校・課題）は分野の有無によらず未分類扱い
 * - 対応付けなしの行は集計に入れない（共通表示に出さず詳細表示のみ）
 * - 合計行と大問行の二重計上は countableItems で避ける
 */
export function aggregateByField(items: MockExamItem[]): FieldAggregate[] {
  const map = new Map<string, MockExamItem[]>();
  for (const item of countableItems(items)) {
    const bucket = commonFieldBucket(item);
    if (bucket === null) continue;
    const key = `${item.subject}\n${bucket}`;
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  }
  return [...map.entries()]
    .map(([key, list]) => {
      const subject = list[0].subject;
      const field = key.slice(subject.length + 1);
      const totalMax = list.reduce((a, i) => a + (i.max > 0 ? i.max : 0), 0);
      const totalScore = list.reduce((a, i) => a + i.score, 0);
      return {
        subject,
        field,
        isUnclassified: field === '',
        label: field || UNCLASSIFIED_FIELD,
        items: list,
        totalMax,
        totalScore,
        lossRate: lossRate(totalMax, totalScore),
      };
    })
    .sort(compareFields);
}

export interface MatrixColumn {
  exam: string;
  date: string;
  key: string;
}

export interface MatrixCell {
  totalMax: number;
  totalScore: number;
  lossRate: number;
}

export interface MatrixRow {
  subject: string;
  field: string;
  isUnclassified: boolean;
  label: string;
  /** 列（模試）ごとのセル。データが無い模試は null */
  cells: (MatrixCell | null)[];
}

export interface MockMatrix {
  /** 模試の列（古い順→新しい順） */
  columns: MatrixColumn[];
  /** 科目×分野の行 */
  rows: MatrixRow[];
}

/**
 * 分野×模試マトリクスを生成する。
 * - 列は模試（模試名＋日付）を日付順（古い順→新しい順）に並べる
 * - 行は科目×共通分野（公式カテゴリは対応表で共通分野へ寄せる）。
 *   field未設定は「未分類」行に集約し、対応付けなしの行は入れない
 * - セルはその共通分野に寄る行の配点・得点合計から計算した失点率（配点加重）
 * - subject を渡すとその科目だけに絞る（列もその科目がある模試だけになる）
 */
export function buildMatrix(
  items: MockExamItem[],
  subject?: string
): MockMatrix {
  const filtered = subject
    ? items.filter((i) => i.subject === subject)
    : items;

  const colMap = new Map<string, MatrixColumn>();
  for (const item of filtered) {
    const key = examKey(item.exam, item.date);
    if (!colMap.has(key)) {
      colMap.set(key, { exam: item.exam, date: item.date, key });
    }
  }
  const columns = [...colMap.values()].sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return questionCollator.compare(a.exam, b.exam);
  });

  const rowKeys = aggregateByField(filtered);
  const rows: MatrixRow[] = rowKeys.map((agg) => ({
    subject: agg.subject,
    field: agg.field,
    isUnclassified: agg.isUnclassified,
    label: agg.label,
    cells: columns.map((col) => {
      const cellItems = filtered.filter(
        (i) =>
          examKey(i.exam, i.date) === col.key &&
          i.subject === agg.subject &&
          commonFieldBucket(i) === agg.field
      );
      if (cellItems.length === 0) return null;
      const counted = countableItems(cellItems);
      const totalMax = counted.reduce(
        (a, i) => a + (i.max > 0 ? i.max : 0),
        0
      );
      if (totalMax <= 0) return null;
      const totalScore = counted.reduce((a, i) => a + i.score, 0);
      return { totalMax, totalScore, lossRate: lossRate(totalMax, totalScore) };
    }),
  }));

  return { columns, rows };
}

/**
 * 指定した模試の共通分野別弱点上位 n 件（失点率の高い順、同率は配点の大きい順）。
 * 対応付けなしの行は含めない。examKey は examKey() の戻り値か
 * { exam, date } で渡す。
 */
export function topWeakFields(
  items: MockExamItem[],
  key: string | { exam: string; date: string },
  n = 3
): FieldAggregate[] {
  const k = typeof key === 'string' ? key : examKey(key.exam, key.date);
  const scoped = items.filter((i) => examKey(i.exam, i.date) === k);
  return aggregateByField(scoped)
    .filter((a) => a.totalMax > 0)
    .sort((a, b) => {
      const d = b.lossRate - a.lossRate;
      if (d !== 0) return d;
      if (a.totalMax !== b.totalMax) return b.totalMax - a.totalMax;
      return compareFields(a, b);
    })
    .slice(0, Math.max(0, n));
}

/** 解き直しタスクのタイトル（例: 解き直し 英語大問3 / 合計なら 解き直し 英語） */
export function reviewTaskTitle(subject: string, question: string): string {
  const s = subject.trim();
  const q = question.trim();
  if (!q || q === TOTAL_QUESTION) return `解き直し ${s}`;
  return `解き直し ${s}${q}`;
}

/**
 * 失点率に応じた背景色。青 #3B5BFF の濃淡（rgba）で、
 * 失点率が高いほど濃くする。墨文字が読める濃さに収める。
 */
export function lossTint(rate: number): string {
  const r = Math.min(1, Math.max(0, Number.isFinite(rate) ? rate : 0));
  const alpha = 0.03 + r * 0.35;
  return `rgba(59,91,255,${alpha.toFixed(2)})`;
}

export interface MockInputErrors {
  exam?: string;
  date?: string;
  subject?: string;
  question?: string;
  max?: string;
  score?: string;
}

export interface MockInputValidation {
  ok: boolean;
  errors: MockInputErrors;
}

function isValidYmd(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

/** 入力検証（模試名必須・配点>0・得点>=0・得点<=配点・日付形式） */
export function validateMockInput(input: {
  exam: string;
  /** 模試の種類は選択式のため検証しない（未知値は Worker がその他に寄せる） */
  kind?: string;
  date: string;
  subject: string;
  question: string;
  /** 分野は任意（未設定のまま保存できるため検証しない） */
  field?: string;
  max: number | string;
  score: number | string;
}): MockInputValidation {
  const errors: MockInputErrors = {};
  if (!input.exam.trim()) errors.exam = '模試名を入力してください';
  if (!isValidYmd(input.date.trim())) {
    errors.date = '日付は YYYY-MM-DD 形式で入力してください';
  }
  if (!input.subject.trim()) errors.subject = '科目を選んでください';
  if (!input.question.trim()) errors.question = '大問を選んでください';

  const max = typeof input.max === 'string' ? Number(input.max) : input.max;
  const score =
    typeof input.score === 'string' ? Number(input.score) : input.score;
  const maxOk = Number.isFinite(max) && max > 0;
  if (!maxOk) errors.max = '配点は0より大きい数を入力してください';
  if (!Number.isFinite(score) || score < 0) {
    errors.score = '得点は0以上の数を入力してください';
  } else if (maxOk && score > max) {
    errors.score = '得点は配点以下にしてください';
  }

  return { ok: Object.keys(errors).length === 0, errors };
}
