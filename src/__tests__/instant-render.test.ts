import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  applyPendingToData,
  loadQueue,
  runMutation,
} from '../lib/offlineQueue';
import {
  clearTimerSession,
  getOpenRecord,
  getTimerSession,
  setTimerSession,
  syncOpenRecord,
} from '../lib/timerStore';
import { startTimer, stopTimer } from '../lib/timerOps';
import type { DashData } from '../lib/api';

/**
 * 即時描画の回帰テスト（本人決定 2026-12-10「即時描画命」）:
 * - 通信が遅れていても、開始・終了・チェックは押した瞬間に
 *   ローカル状態へ反映される。
 * - 取得開始後に行われた操作は、古い取得結果で巻き戻らない。
 */

const baseData = {
  today: '2026-12-10',
  todayTasks: [
    {
      id: 't1', title: '場合の数 1-5', done: false, due: null,
      date: '2026-12-10', subject: '数学', material: '青チャートIA',
      materialId: 'm1', parentId: null, parent: '青チャートIA', est: 30,
      created: '2026-12-01', hasChildren: false,
    },
  ],
  kadai: [],
  openRecord: null,
  todayRecords: [],
  streak: 0,
  weekMinutes: 0,
  materials: ['青チャートIA'],
  taskOptions: ['場合の数 1-5'],
  rangeFrom: '2026-12-07',
  rangeTo: '2026-12-13',
} as unknown as DashData;

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await loadQueue();
  clearTimerSession();
  jest.clearAllMocks();
});

describe('タイマー即時描画（通信遅延下）', () => {
  it('開始は送信完了を待たずに計測中表示になり、終了も即座に消える', async () => {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('/api/record/start')) {
        // サーバー応答を意図的に遅らせる
        await new Promise<void>((r) => setTimeout(r, 300));
        return jsonResponse({ id: 'rec-real-1' });
      }
      if (u.includes('/api/record/stop')) return jsonResponse({ ok: true });
      if (u.includes('/api/record/update')) return jsonResponse({ ok: true });
      return jsonResponse(baseData);
    }) as any;

    const startPromise = startTimer({
      name: '場合の数 1-5',
      materialId: 'm1',
      material: '青チャートIA',
      subject: '数学',
    });
    // 送信が終わる前に、既に計測中表示になっている
    expect(getTimerSession()?.state).toBe('running');
    expect(getOpenRecord()).not.toBeNull();

    const stopPromise = stopTimer();
    // 開始の送信がまだ終わっていなくても、終了表示は即座に切り替わる
    expect(getTimerSession()).toBeNull();
    expect(getOpenRecord()).toBeNull();

    const startResult = await startPromise;
    const stopResult = await stopPromise;
    expect(startResult.status).not.toBe('failed');
    expect(stopResult.status).not.toBe('failed');
    expect(getTimerSession()).toBeNull();
  });

  it('終了後に届いた古い取得結果で計測中表示が復活しない', () => {
    const fetchStartedAt = Date.now() - 5000;
    setTimerSession(
      {
        state: 'running',
        recordId: 'rec-1',
        name: '場合の数 1-5',
        materialId: 'm1',
        material: '青チャートIA',
        subject: '数学',
        segmentStartedAtMs: Date.now() - 60000,
        accumulatedMs: 0,
        firstStartedAtMs: Date.now() - 60000,
        updatedAtMs: Date.now(),
      },
      true
    );
    clearTimerSession(true);
    expect(getOpenRecord()).toBeNull();

    // 取得開始時点ではまだ計測中だった古い結果が後から届く
    const kept = syncOpenRecord(
      {
        id: 'rec-1',
        name: '場合の数 1-5',
        start: '2026-12-10T19:00:00+09:00',
        end: null,
        memo: '',
        materialId: 'm1',
        material: '青チャートIA',
        subject: '数学',
      },
      fetchStartedAt
    );
    expect(kept).toBe(true);
    expect(getOpenRecord()).toBeNull();
    expect(getTimerSession()).toBeNull();
  });
});

describe('チェック即時描画（再取得の巻き戻し防止）', () => {
  it('未送信のチェックは取得結果へ重なって維持される', async () => {
    global.fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    }) as any;

    const r = await runMutation('toggle', { id: 't1', done: true }, 'タスク完了');
    expect(r.status).toBe('queued');

    // サーバー結果（未完了のまま）へ保留操作を重ねる
    const merged = applyPendingToData(baseData);
    expect(merged.todayTasks[0].done).toBe(true);
  });
});
