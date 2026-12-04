import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useAuth } from '../lib/AuthContext';
import { GlassFill } from '../components/GlassFill';
import { C, FONT, common, glassShadow } from '../lib/theme';

// Web 版ログイン（page.js の LOGIN_HTML）が正:
// 地色の中央にガラスカード（max-width 340 / radius 20 / padding 30px 28px）、
// h1「MUSE DASH」24px/900、入力は radius 10・border hair2・bg .7、
// ボタンは charcoal・radius 10・min-height 48・15px/700・ラベル「開く」。
// ※ Web ログインだけ Zen Kaku を読み込むが、アプリ全体のフォント決定
//   （2026-12-02: システムフォント）に従い RN ではシステムフォントを使う。
export default function LoginScreen() {
  const { signIn } = useAuth();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [focus, setFocus] = useState(false);

  const submit = async () => {
    if (!pw || busy) return;
    setBusy(true);
    setErr('');
    try {
      await signIn(pw);
      // 遷移は _layout の Gate が行う
    } catch {
      setErr('パスワードが違います');
      setBusy(false);
    }
  };

  return (
    <View style={[common.screen, styles.wrap]}>
      <View style={styles.card}>
        <GlassFill radius={20} intensity={60} />
        <Text style={styles.h1}>
          <Text style={styles.h1b}>MUSE</Text> DASH
        </Text>
        <Text style={styles.err}>{err}</Text>
        <TextInput
          style={[styles.input, focus && styles.inputFocus]}
          value={pw}
          onChangeText={setPw}
          placeholder="パスワード"
          placeholderTextColor={C.faint}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={submit}
          returnKeyType="go"
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
        />
        <Pressable
          style={[styles.btn, busy && { opacity: 0.6 }]}
          onPress={submit}
          disabled={busy}
          accessibilityLabel="開く"
        >
          {busy ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.btnText}>開く</Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: C.glass,
    borderWidth: 1,
    borderColor: C.glassBorder,
    borderRadius: 20,
    paddingVertical: 30,
    paddingHorizontal: 28,
    ...glassShadow,
  },
  h1: {
    fontFamily: FONT,
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: 0.48,
    color: C.ink,
    marginBottom: 6,
  },
  h1b: { fontWeight: '900' },
  err: {
    fontFamily: FONT,
    color: C.red,
    fontSize: 13,
    minHeight: 20,
    marginTop: 12,
  },
  input: {
    fontFamily: FONT,
    width: '100%',
    padding: 12,
    borderWidth: 1,
    borderColor: C.hair2,
    borderRadius: 10,
    fontSize: 16,
    backgroundColor: 'rgba(255,255,255,0.7)',
    color: C.ink,
  },
  inputFocus: {
    borderColor: C.charcoal,
    backgroundColor: '#fff',
  },
  btn: {
    width: '100%',
    marginTop: 12,
    padding: 12,
    borderRadius: 10,
    backgroundColor: C.charcoal,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: {
    fontFamily: FONT,
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
});
