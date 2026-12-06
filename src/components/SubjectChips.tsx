import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { RECORD_SUBJECTS } from '../lib/subjects';
import { C, FONT } from '../lib/theme';

/**
 * 科目チップ（Phase 33）: 記録の科目を1タップで選ぶ。
 * value が "" のときは未選択。選択中のチップをもう一度押すと未選択に戻る
 * （クリア）。フリー開始フォームと記録編集ポップアップで共用する。
 */
export function SubjectChips({
  value,
  onChange,
}: {
  value: string;
  onChange: (subject: string) => void;
}) {
  return (
    <View style={styles.row} testID="subject-chips">
      {RECORD_SUBJECTS.map((s) => {
        const on = value === s;
        return (
          <Pressable
            key={s}
            testID={`subject-chip-${s}`}
            onPress={() => onChange(on ? '' : s)}
            style={[styles.chip, on && styles.chipOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
          >
            <Text style={[styles.chipText, on && { color: '#fff' }]}>{s}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: C.glassBorder,
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  chipOn: { backgroundColor: '#111827', borderColor: '#111827' },
  chipText: {
    fontFamily: FONT,
    fontSize: 13,
    fontWeight: '500',
    color: C.ink,
  },
});
