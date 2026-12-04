import type { ElementRef, RefObject } from 'react';
import type { View } from 'react-native';
import { toPng } from 'html-to-image';

/**
 * 学習記録シートを PNG 化してダウンロードする（Web）。
 * シートのルートには nativeID="record-sheet" が付いており、RN Web では
 * そのまま DOM の id になるため、要素を直接つかんで DOM-to-image する。
 * 検証用に最後の PNG（data URL）を window.__lastSheetPng にも残す。
 */
export async function captureAndShareSheet(
  _ref: RefObject<ElementRef<typeof View> | null>,
  filename: string
): Promise<void> {
  const node = document.getElementById('record-sheet');
  if (!node) throw new Error('シートが見つかりません');
  const dataUrl = await toPng(node, {
    pixelRatio: 2,
    backgroundColor: '#ffffff',
  });
  (window as unknown as { __lastSheetPng?: string }).__lastSheetPng = dataUrl;
  const a = document.createElement('a');
  a.download = filename;
  a.href = dataUrl;
  a.click();
}
