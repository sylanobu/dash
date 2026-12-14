import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { C, FONT } from '../lib/theme';
import { reportClientError } from '../lib/api';

/**
 * 防御用のエラーバウンダリ（Phase 8）: 時間割のジェスチャ周りなどで
 * レンダー中に例外が出てもアプリ全体が落ちないよう、対象画面だけを
 * 「再表示」ボタン付きのフォールバックに置き換える。
 */
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode; label?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    // 診断用にコンソールへ残す（画面には出さない）
    console.error('[ErrorBoundary]', this.props.label ?? '', error);
    // 実機でしか出ない例外を特定できるよう Worker へ送る（失敗しても無視）
    reportClientError(this.props.label ?? '', error);
  }

  render() {
    if (this.state.error) {
      return (
        <View style={styles.wrap}>
          <Text style={styles.title}>表示中に問題が発生しました</Text>
          <Text style={styles.note}>
            アプリは動作しています。下のボタンで画面を開き直してください。
          </Text>
          <Pressable
            style={styles.btn}
            onPress={() => this.setState({ error: null })}
          >
            <Text style={styles.btnText}>再表示</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    gap: 10,
    backgroundColor: C.bg,
  },
  title: { fontFamily: FONT, fontSize: 15, fontWeight: '700', color: C.ink },
  note: {
    fontFamily: FONT,
    fontSize: 13,
    color: C.slate,
    textAlign: 'center',
    lineHeight: 20,
  },
  btn: {
    marginTop: 8,
    backgroundColor: C.ink,
    borderRadius: 999,
    paddingVertical: 10,
    paddingHorizontal: 22,
  },
  btnText: { fontFamily: FONT, fontSize: 13, fontWeight: '700', color: '#fff' },
});
