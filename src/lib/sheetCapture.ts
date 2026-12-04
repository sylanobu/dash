import type { Component, ElementRef, RefObject } from 'react';
import type { View } from 'react-native';
import { captureRef } from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';

/**
 * 学習記録シート（View）を PNG 化して共有シートを開く（ネイティブ）。
 * react-native-view-shot は Expo Go 同梱モジュール（SDK 58 公式ドキュメントで
 * "Included in Expo Go" を確認済み）。Web 実装は sheetCapture.web.ts。
 */
export async function captureAndShareSheet(
  ref: RefObject<ElementRef<typeof View> | null>,
  _filename: string
): Promise<void> {
  if (!ref.current) throw new Error('シートが見つかりません');
  const uri = await captureRef(
    ref as unknown as RefObject<Component | null>,
    { format: 'png', quality: 1, result: 'tmpfile' }
  );
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('この端末では共有が使えません');
  }
  await Sharing.shareAsync(uri, {
    mimeType: 'image/png',
    dialogTitle: '学習記録を共有',
    UTI: 'public.png',
  });
}
