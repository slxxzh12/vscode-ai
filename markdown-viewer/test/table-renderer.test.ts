import { describe, expect, it } from 'vitest';
import { extractTable } from '../src/vue/table-renderer';

describe('extractTable', () => {
  it('extracts headers and rows', () => {
    const el = document.createElement('table');
    el.innerHTML = '<thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody>';
    const result = extractTable(el);
    expect(result).toMatchObject({ headers: ['a', 'b'], rows: [['1', '2']] });
    expect(result?.cellRanges).toEqual({ header: [null, null], rows: [[null, null]] });
  });

  it('reads cell source ranges from data attributes', () => {
    const el = document.createElement('table');
    el.innerHTML =
      '<thead><tr><th data-src-from="2" data-src-to="3">a</th></tr></thead>' +
      '<tbody><tr><td data-src-from="10" data-src-to="11">1</td></tr></tbody>';
    expect(extractTable(el)?.cellRanges).toEqual({
      header: [{ from: 2, to: 3 }],
      rows: [[{ from: 10, to: 11 }]],
    });
  });

  it('returns null for nested tables', () => {
    const el = document.createElement('table');
    el.innerHTML = '<thead><tr><th>a</th></tr></thead><tbody><tr><td><table><tr><td>x</td></tr></table></td></tr></tbody>';
    expect(extractTable(el)).toBeNull();
  });
});
