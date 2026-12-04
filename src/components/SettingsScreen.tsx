import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Constants from 'expo-constants';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../lib/AuthContext';
import { ensureCalWeek, useCalStore } from '../lib/calStore';
import { clearAppCache } from '../lib/cacheClear';
import { mondayOf, todayJst } from '../lib/date';
import {
  setCalendarHidden,
  setPref,
  useHiddenCalendars,
  usePref,
} from '../lib/prefs';
import { C, FONT, common } from '../lib/theme';
import { Popup, SwitchRow } from './fields';
import { DelConfirm } from './EditPopups';
import { useTabBarClearance } from '../lib/useTabBarClearance';
import { BUILD_DATE_ISO } from '../lib/version';
import { GlassFill } from './GlassFill';
import { Btn, Flash, useFlash } from './ui';

/** 「2026年12月3日 20:29」形式（JST の日時） */
function fmtBuildDate(iso: string): string {
  const d = new Date(iso);
  const jst = new Date(d.getTime() + 9 * 3600 * 1000);
  const hh = String(jst.getUTCHours()).padStart(2, '0');
  const mm = String(jst.getUTCMinutes()).padStart(2, '0');
  return `${jst.getUTCFullYear()}年${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日 ${hh}:${mm}`;
}

/**
 * 設定タブ（ユーザー指定で追加した5タブ目。Web 版には無い RN 側の追加画面）。
 * 最低限ログアウトを置き、フッターにバージョンと最終更新（日時）を出す。
 * 最終更新はビルド/公開時に生成される src/lib/version.ts のタイムスタンプ。
 */
export default function SettingsScreen() {
  const { signOut } = useAuth();
  // Phase 10: ハプティクスの設定（既定 ON）
  // Phase 18: 終了サウンド廃止に伴いサウンド設定は削除
  const hapticsOn = usePref('haptics');
  // Phase 13（項目D）: 表示するカレンダーの選択
  const calStore = useCalStore();
  const calendars = calStore.data?.calendars || [];
  const hiddenCals = useHiddenCalendars();
  useEffect(() => {
    // カレンダー一覧の取得元（無ければ今週分を取りに行く）
    if (!calStore.data) ensureCalWeek(mondayOf(todayJst()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const insets = useSafeAreaInsets();
  const bottomClearance = useTabBarClearance(30);
  const [busy, setBusy] = useState(false);
  // Phase 11（項目3）: キャッシュ削除の確認ポップアップと完了トースト
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [toast, flash] = useFlash();
  const version = Constants.expoConfig?.version || '—';

  const doClearCache = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearAppCache();
      // Web は clearAppCache の中でハードリロードする（ここには戻らない）
      setConfirmOpen(false);
      flash('キャッシュを削除しました');
    } finally {
      setClearing(false);
    }
  };

  const logout = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await signOut();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={common.screen}>
      <ScrollView
        contentContainerStyle={{
          paddingBottom: bottomClearance,
          paddingTop: insets.top,
        }}
      >
        <View style={styles.head}>
          <Text style={styles.title}>設定</Text>
        </View>

        <View style={[common.card, { marginTop: 0 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>アカウント</Text>
          </View>
          <Text style={styles.note}>
            ログアウトすると、次回はパスワードの入力が必要になります。
          </Text>
          <Btn
            label="ログアウト"
            variant="ghost"
            disabled={busy}
            onPress={logout}
            style={{ marginTop: 14 }}
          />
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>フィードバック</Text>
          </View>
          <SwitchRow
            label="触覚フィードバック"
            value={hapticsOn}
            onChange={(v) => setPref('haptics', v)}
          />
          <Text style={styles.note}>
            ドラッグの着地、時刻ホイール、タスク完了、タイマー開始・停止、保存成功で軽く振動します（アプリ版のみ）。
          </Text>
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>表示するカレンダー</Text>
          </View>
          <Text style={styles.note}>
            オフにしたカレンダーの予定は、カレンダー・時間割・週間表示に出なくなります。
          </Text>
          {calendars.length === 0 ? (
            <Text style={[styles.note, { marginTop: 10 }]}>
              カレンダー一覧を読み込み中です。
            </Text>
          ) : (
            calendars.map((c, i) => (
              <View key={c.href || c.name} style={i > 0 ? { marginTop: 10 } : { marginTop: 10 }}>
                <SwitchRow
                  label={c.name}
                  value={!hiddenCals.includes(c.name)}
                  onChange={(v) => setCalendarHidden(c.name, !v)}
                />
              </View>
            ))
          )}
        </View>

        <View style={[common.card, { marginTop: 14 }]}>
          <GlassFill radius={26} />
          <View style={common.cardHead}>
            <Text style={common.cardTitle}>データ</Text>
          </View>
          <Text style={styles.note}>
            表示がおかしいときに、端末に残ったキャッシュ（予定データの控えや Web の古い部品）を消します。ログイン状態と設定は消えません。
          </Text>
          <Btn
            label="キャッシュを削除"
            variant="ghost"
            onPress={() => setConfirmOpen(true)}
            style={{ marginTop: 14 }}
          />
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>Muse Dash バージョン {version}</Text>
          <Text style={styles.footerText}>
            最終更新 {fmtBuildDate(BUILD_DATE_ISO)}
          </Text>
        </View>
      </ScrollView>

      {/* キャッシュ削除の確認（項目3: 押下前に必ず確認を出す） */}
      <Popup
        visible={confirmOpen}
        title="キャッシュを削除"
        onClose={() => setConfirmOpen(false)}
      >
        <Text style={styles.note}>
          予定データのキャッシュと、Web の場合はブラウザのキャッシュを削除します。ログイントークンと設定（トグル類）は保持されます。
        </Text>
        <DelConfirm
          text="キャッシュを削除しますか？"
          busy={clearing}
          onCancel={() => setConfirmOpen(false)}
          onGo={doClearCache}
        />
      </Popup>

      <Flash toast={toast} />
    </View>
  );
}

const styles = StyleSheet.create({
  head: {
    paddingHorizontal: 14,
    paddingTop: 10,
    marginBottom: 14,
  },
  title: { fontFamily: FONT, fontSize: 17, fontWeight: '700', color: C.ink },
  note: { fontFamily: FONT, fontSize: 13, color: C.slate, lineHeight: 20 },
  footer: {
    alignItems: 'center',
    gap: 4,
    marginTop: 28,
    paddingHorizontal: 14,
  },
  footerText: {
    fontFamily: FONT,
    fontSize: 12,
    color: C.slate,
    fontVariant: ['tabular-nums'],
  },
});
