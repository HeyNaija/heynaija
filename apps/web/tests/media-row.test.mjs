import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mediaRow } from '../lib/media-row.ts'

const of = (...sizes) => mediaRow(sizes.map(([width, height]) => ({ width, height })))
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.01, `${actual} is not ${expected}`)

test('two tall pictures sit side by side, whole', () => {
  const row = of([1080, 1350], [1080, 1350])
  assert.equal(row.kind, 'pair')
  near(row.ratio, 1.6)
  assert.deepEqual(row.shares, [0.5, 0.5])
  // Each takes the width its own shape needs at the height they share.
  const mixed = of([900, 1600], [1000, 1000])
  assert.equal(mixed.kind, 'pair')
  near(mixed.shares[0], 0.36)
  near(mixed.shares[1], 0.64)
})

test('two wide pictures slide, with the second showing at the edge', () => {
  const row = of([1600, 1200], [1600, 1200])
  assert.equal(row.kind, 'slide')
  // X: 414 by 352 in a post 518 wide.
  near(1 / row.ratio, 0.68)
  assert.deepEqual(row.shares, [0.8, 0.8])
})

test('three or four always slide, all as tall as each other', () => {
  const tall = of([1080, 1350], [1080, 1350], [1080, 1350])
  assert.equal(tall.kind, 'slide')
  // X: 308 by 385 in a post 518 wide.
  near(1 / tall.ratio, 0.75)
  for (const share of tall.shares) near(share, 0.6)
  // Wide ones after a tall one keep its height, cut at the sides.
  const mixed = of([1080, 1350], [1080, 718], [1080, 718], [1080, 718])
  near(1 / mixed.ratio, 0.75)
  near(mixed.shares[1], 0.8)
})

test('there is always more to see in a row that slides', () => {
  const shapes = [[9, 16], [3, 4], [4, 5], [1, 1], [4, 3], [16, 9], [3, 1], [1, 4]]
  for (const a of shapes) for (const b of shapes) for (const c of shapes) {
    for (const row of [of(a, b), of(a, b, c)]) {
      const total = row.shares.reduce((sum, share) => sum + share, 0)
      if (row.kind === 'pair') near(total, 1)
      else assert.ok(total > 1 && row.shares[0] <= 0.8, `${a} ${b} ${c}: ${row.shares}`)
      // Never taller than it is wide by more than a pair of 9:16 pictures needs.
      assert.ok(1 / row.ratio <= 0.9)
    }
  }
})
