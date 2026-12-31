// The charts and tables a model writes in a reply.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cells, chartOf, tableAt, ticks } from '../src/chartdata.ts'

const chart = (c) => chartOf(JSON.stringify(c))
const bar = { type: 'bar', title: 'Sales', labels: ['Jan', 'Feb'], series: [{ name: '2026', values: [10, 12] }] }

test('a whole chart is read', () => {
  assert.deepEqual(chart(bar), { ...bar, unit: '' })
})

test('a block that would draw something untrue is not a chart', () => {
  for (const bad of [
    { ...bar, type: 'donut' },
    { ...bar, labels: ['Jan'] },
    { ...bar, labels: undefined },
    { ...bar, series: [] },
    { ...bar, series: [{ values: [1, '2'] }] },
    { ...bar, series: [{ values: [1, null] }] },
    { ...bar, series: Array(5).fill(bar.series[0]) },
    { ...bar, type: 'pie', series: [{ values: [1, -1] }] },
    { ...bar, type: 'pie', series: [{ values: [0, 0] }] },
  ]) assert.equal(chart(bad), null, JSON.stringify(bad))
  assert.equal(chartOf('{"type": "bar", '), null)
  assert.equal(chartOf('null'), null)
})

test('a pie written as one series for each slice', () => {
  const c = chart({ type: 'pie', series: [{ name: 'Models', values: [3] }, { name: 'Free', values: [1] }] })
  assert.deepEqual([c.labels, c.series[0].values], [['Models', 'Free'], [3, 1]])
})

test('a pie with more slices than colours is drawn as bars', () => {
  assert.equal(chart({ type: 'pie', labels: ['a', 'b', 'c', 'd', 'e'], series: [{ values: [1, 2, 3, 4, 5] }] }).type, 'bar')
})

test('the axis has round steps and holds zero', () => {
  assert.deepEqual(ticks([320, 165]), [0, 100, 200, 300, 400])
  assert.deepEqual(ticks([-1, 31]), [-10, 0, 10, 20, 30, 40])
  assert.deepEqual(ticks([0, 0]), [0, 1])
  assert.deepEqual(ticks([0.07, 0.3]), [0, 0.1, 0.2, 0.3])
})

test('tables', () => {
  assert.deepEqual(cells('| a | b \\| c |'), ['a', 'b | c'])
  assert.equal(cells('a | b'), null)
  assert.equal(cells('|'), null)
  assert.ok(tableAt(['| a | b |', '|:--|--:|'], 0))
  assert.ok(!tableAt(['| a | b |', '| 1 | 2 |'], 0))
  assert.ok(!tableAt(['| a |'], 0))
})
