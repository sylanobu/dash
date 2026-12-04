import { Platform, StyleSheet } from 'react-native';

// Muse Dash v12 のデザイン・トークン（Web 版 index.css の :root が正）。
// 有彩色は朱 #E03E2D（LIVE・超過）と青 #3B5BFF（進捗・前進）だけ。
export const C = {
  bg: '#EDF1F5',
  ink: '#141820',
  charcoal: '#181C24',
  slate: '#5A6475',
  faint: '#8A94A6',
  hair: 'rgba(20,24,32,0.05)',
  hair2: 'rgba(20,24,32,0.14)',
  line12: 'rgba(100,116,139,0.12)',
  glass: 'rgba(255,255,255,0.62)',
  glassHi: 'rgba(255,255,255,0.85)',
  glassBorder: 'rgba(255,255,255,0.75)',
  red: '#E03E2D',
  blue: '#3B5BFF',
  // 旧名のエイリアス（移行用）
  card: 'rgba(255,255,255,0.62)',
  cardBorder: 'rgba(255,255,255,0.75)',
  line: 'rgba(100,116,139,0.12)',
  text: '#141820',
  muted: '#5A6475',
  black: '#181C24',
  fieldBg: 'rgba(255,255,255,0.55)',
  fieldBorder: 'rgba(100,116,139,0.18)',
};

// Web の --gothic スタック。ネイティブは OS 標準（iOS は SF+ヒラギノ）を使う。
export const FONT: string | undefined = Platform.select({
  web: '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Yu Gothic", Meiryo, sans-serif',
  default: undefined,
});

// Web の --glass-shadow: 0 8px 32px rgba(15,23,42,.05) の RN 近似
export const glassShadow = {
  shadowColor: '#0F172A',
  shadowOffset: { width: 0, height: 8 },
  shadowOpacity: 0.05,
  shadowRadius: 32,
  elevation: 8,
} as const;

/**
 * Web の backdrop-filter: blur(20px) saturate(140%)（ガラス面共通）。
 * Web では実際に効かせて背後の滲みを Web と揃える。ネイティブでは無視される
 * （ネイティブ側の残差として DESIGN-NOTES に記録）。
 */
export const glassBlur: Record<string, string> = Platform.select({
  web: { backdropFilter: 'blur(20px) saturate(140%)' },
  default: {},
}) as Record<string, string>;

// 白ピル（タブ/セグメント）の影: 0 2px 10px rgba(15,23,42,.10)
export const pillShadow = {
  shadowColor: '#0F172A',
  shadowOffset: { width: 0, height: 2 },
  shadowOpacity: 0.1,
  shadowRadius: 10,
  elevation: 2,
} as const;

export const common = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: C.bg,
  },
  // .card: ガラス + radius 26 + padding 20
  card: {
    backgroundColor: C.glass,
    borderColor: C.glassBorder,
    borderWidth: 1,
    borderRadius: 26,
    padding: 20,
    marginHorizontal: 14,
    marginTop: 18,
    ...glassShadow,
    ...glassBlur,
  },
  // .card.bare 相当: 背景なし。画面側で paddingHorizontal 14 を付ける前提
  bare: {
    paddingHorizontal: 14,
    paddingTop: 4,
  },
  // .card h2: 13px / 500 / ink / letter-spacing .09em
  cardTitle: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
    letterSpacing: 1.17,
  },
  // .card h2 の行（タイトル + 右端の .total）
  cardHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    paddingBottom: 2,
    marginBottom: 8,
  },
  // .card h2 .total: 16px / 500 / tabular
  cardTotal: {
    fontFamily: FONT,
    marginLeft: 'auto',
    fontSize: 16,
    fontWeight: '500',
    color: C.ink,
    fontVariant: ['tabular-nums'],
  },
  // .group-label / .day-head は各画面側で定義（文脈で寸法が違うため）
  // .btn: 全てピル型、min-height 48、padding 0 20、14px/500
  btn: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.charcoal,
    borderWidth: 1,
    borderColor: C.charcoal,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  btnText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 14,
    fontWeight: '500',
  },
  // .btn.blue: 前進アクション
  btnBlue: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.blue,
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.4)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  // .btn.ghost
  btnGhost: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.65)',
    borderWidth: 1,
    borderColor: C.hair2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  btnGhostText: {
    fontFamily: FONT,
    color: C.ink,
    fontSize: 14,
    fontWeight: '500',
  },
  // .btn.line
  btnLine: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: C.hair2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  btnLineText: {
    fontFamily: FONT,
    color: C.slate,
    fontSize: 14,
    fontWeight: '500',
  },
  // .btn.small
  btnSmall: {
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: C.charcoal,
    borderWidth: 1,
    borderColor: C.charcoal,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  btnSmallText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 13,
    fontWeight: '500',
  },
  // .btn.blue.small（時刻ホイールの「決定」など）
  btnBlueSmall: {
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: C.blue,
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.4)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  // 旧名（移行用）: primaryBtn = .btn（黒ピル）、blueBtn = .btn.blue
  primaryBtn: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.charcoal,
    borderWidth: 1,
    borderColor: C.charcoal,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 14,
    fontWeight: '500',
  },
  blueBtn: {
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: C.blue,
    borderWidth: 1,
    borderColor: 'rgba(59,91,255,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // .field-wrap / input: radius 20、min-height 52、16px
  field: {
    fontFamily: FONT,
    backgroundColor: C.fieldBg,
    borderColor: C.fieldBorder,
    borderWidth: 1,
    borderRadius: 20,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 9,
    fontSize: 16,
    color: C.ink,
  },
  fieldFocus: {
    borderColor: 'rgba(59,91,255,0.55)',
    backgroundColor: 'rgba(255,255,255,0.78)',
  },
  // .empty
  empty: {
    fontFamily: FONT,
    fontSize: 13.5,
    color: C.slate,
    paddingVertical: 16,
    paddingHorizontal: 2,
    lineHeight: 24,
  },
});
