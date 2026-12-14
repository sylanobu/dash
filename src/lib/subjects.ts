/**
 * 記録の科目: 記録DB「科目」select の選択肢。
 * Phase 33 では計画の5科目＋学校科目の独自リストだったが、Phase 33b の
 * ユーザー指示（2026-12-05「てかノーションに従おう」）で、タスクDBの
 * 「科目」プロパティの選択肢と完全一致させることにした（実測 2026-12-05:
 * 11択・この順序）。Worker の RECORD_SUBJECTS（muse-dash-api/react/
 * worker-v12.js）と必ず同じ並び・同じ値にすること。正は Notion 側。
 */
export const RECORD_SUBJECTS: string[] = [
  '英語',
  '数学',
  '国語',
  '日本史',
  '物理基礎',
  '化学基礎',
  '情報',
  '政治・経済',
  '副教科',
  '学校',
  '課題',
];

/**
 * 学習記録表の帯バー（Phase 40）の科目色。キーは Worker が解決した
 * 5バケット（英語・数学・国語・日本史・その他）。色は統計の教材
 * パレット（StatsScreen の PALETTE）と同じ色系から科目ごとに固定で
 * 割り当てた。Worker の SUBJECT_BAR_COLORS（muse-dash-api/react/
 * worker-v12.js）と必ず同じ値にすること。
 * Phase 41 で帯の色分けは廃止（バーは無彩色）したが、科目解決とこの
 * パレット自体は将来の利用に備えて残す。
 */
export const SUBJECT_BAR_COLORS: Record<string, string> = {
  英語: '#3B5BFF',
  数学: '#0EA5A4',
  国語: '#EF6C7A',
  日本史: '#B08968',
  その他: '#8B7CF6',
};

/** 課題・未判定のバーの色（統計の未判定グレーと同じ） */
export const SUBJECT_BAR_COLOR_NONE = '#B6BEC9';

export function subjectBarColor(subject?: string | null): string {
  return (subject && SUBJECT_BAR_COLORS[subject]) || SUBJECT_BAR_COLOR_NONE;
}

/**
 * 統計の教材別集計（日次サマリー「教材別」）のバケット名。
 * 教材があれば教材名、無ければ記録自身の科目、どちらも無いときだけ
 * 「未判定」。単独タスク（元教材なし）から作られた記録は科目が付くのが
 * 正常で、未判定にはしない（2026-12-11）。
 * Worker の aggregateRecords（muse-dash-api/react/worker-v12.js）が
 * 同じ規則で集計する。変更時は両方をそろえること。
 */
export function recordStatsBucket(
  materialName: string | null | undefined,
  subject: string | null | undefined
): string {
  if (materialName) return materialName;
  if (subject) return subject;
  return '未判定';
}
