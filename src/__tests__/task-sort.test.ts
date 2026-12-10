import { sortTasksForDisplay } from '../lib/api';
import type { DashTask } from '../lib/api';

function t(partial: Partial<DashTask>): DashTask {
  return {
    id: partial.id ?? Math.random().toString(36),
    title: partial.title ?? '',
    done: partial.done ?? false,
    material: partial.material ?? '',
    parent: partial.parent ?? '',
    ...partial,
  } as DashTask;
}

describe('sortTasksForDisplay', () => {
  it('未完了を名前順で上に、完了済みは下に置く', () => {
    const sorted = sortTasksForDisplay([
      t({ title: 'THEME 25', material: '解釈ポラリス1', done: true }),
      t({ title: '文化の始まり', material: '河野塾 日本史通史' }),
      t({ title: '場合の数 1-5', material: '青チャートIA' }),
      t({ title: '場合の数 1-10', material: '青チャートIA' }),
      t({ title: 'THEME 18', material: '解釈ポラリス1' }),
    ]);
    // ja 照合（読み順）: 河野塾 < 解釈ポラリス1 < 青チャートIA、同一教材内は数字順
    expect(sorted.map((x) => x.title)).toEqual([
      '文化の始まり',
      'THEME 18',
      '場合の数 1-5',
      '場合の数 1-10',
      'THEME 25',
    ]);
  });

  it('教材が無ければ親名を接頭辞として並べる', () => {
    const sorted = sortTasksForDisplay([
      t({ title: 'B', parent: '課題' }),
      t({ title: 'A', material: '青チャートIA' }),
    ]);
    // 課題（かだい）< 青チャートIA（せい）で B が先
    expect(sorted.map((x) => x.title)).toEqual(['B', 'A']);
  });
});
