import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// トークンの保存先: ネイティブは SecureStore（Keychain/Keystore）、Web は localStorage
const KEY = 'dash_token';

export async function saveToken(token: string): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      window.localStorage.setItem(KEY, token);
    } catch {
      /* 保存できなくても動作は続ける */
    }
    return;
  }
  await SecureStore.setItemAsync(KEY, token);
}

export async function loadToken(): Promise<string | null> {
  if (Platform.OS === 'web') {
    try {
      return window.localStorage.getItem(KEY);
    } catch {
      return null;
    }
  }
  try {
    return await SecureStore.getItemAsync(KEY);
  } catch {
    return null;
  }
}

export async function clearToken(): Promise<void> {
  if (Platform.OS === 'web') {
    try {
      window.localStorage.removeItem(KEY);
    } catch {
      /* noop */
    }
    return;
  }
  await SecureStore.deleteItemAsync(KEY);
}
