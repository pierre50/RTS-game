const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const app = file => path.join(__dirname, '../app', file)
const constants = {
  CELL_WIDTH: 64,
  CELL_HEIGHT: 32,
  CELL_DEPTH: 16,
  FAMILY_TYPES: { cell: 'cell', unit: 'unit', building: 'building' },
}
const maths = load(app('lib/maths.ts'), { '../constants': constants })
const originalPath = load(path.join(__dirname, 'fixtures/pathfinding-reference.ts'), {
  '../lib/maths': maths,
}).findInstancePath
const optimizedPath = load(app('services/Pathfinding.ts'), { '../lib/maths': maths }).findInstancePath
function random(seed = 7493) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
}
function grid(n, rand, boat = false) {
  return Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => ({
      i,
      j,
      solid: rand() < 0.25,
      category: rand() < 0.18 !== boat ? 'Water' : 'Land',
      waterBorder: rand() < 0.1,
      border: rand() < 0.03,
    }))
  )
}

test('A* preserves the exact route on 800 randomized maps, boats, obstacles and repeated searches', () => {
  const rand = random()
  for (let sample = 0; sample < 800; sample++) {
    const n = 8 + Math.floor(rand() * 25),
      boat = sample % 3 === 0
    const source = grid(n, rand, boat)
    const before = structuredClone(source),
      after = structuredClone(source)
    for (let repeat = 0; repeat < 3; repeat++) {
      const unit = { i: Math.floor(rand() * n), j: Math.floor(rand() * n), category: boat ? 'Boat' : 'Unit' }
      const x = Math.floor(rand() * n),
        y = Math.floor(rand() * n)
      const coordinates = cells => cells.map(c => [c.i, c.j])
      assert.deepEqual(
        coordinates(optimizedPath(unit, x, y, { grid: after, size: n - 1 })),
        coordinates(originalPath(unit, x, y, { grid: before, size: n - 1 })),
        `map ${sample}, command ${repeat}`
      )
      before[x][y].solid = after[x][y].solid = !before[x][y].solid
    }
  }
})

test('occupied destination returns no path without exploring the map; solid start can still move', () => {
  const cells = Array.from({ length: 128 }, (_, i) => Array.from({ length: 128 }, (_, j) => ({ i, j, solid: false })))
  cells[127][127].solid = true
  assert.deepEqual(optimizedPath({ i: 0, j: 0 }, 127, 127, { grid: cells }), [])
  assert.equal(cells.flat().filter(c => c._ps).length, 0)
  cells[0][0].solid = true
  assert.ok(optimizedPath({ i: 0, j: 0 }, 2, 2, { grid: cells }).length)
  assert.deepEqual(optimizedPath({ i: 0, j: 0 }, 0, 0, { grid: cells }), [])
})

test('numeric BFS preserves every capped navigation result and diagnostic', () => {
  const { ReferenceNavigation } = load(path.join(__dirname, 'fixtures/navigation-reference.ts'))
  const { AIStrategy } = load(app('ai/AIStrategy.ts'), {
    '../constants': constants,
    '../lib': maths,
    './AIMilitary': { AIMilitary: class {} },
    './config': load(app('ai/config.ts'), { '../constants': { BUILDING_TYPES: {}, UNIT_TYPES: {} } }),
    './unitGroups': {},
  })
  const rand = random(914)
  for (let sample = 0; sample < 160; sample++) {
    const n = 8 + Math.floor(rand() * 20),
      cells = grid(n, rand, sample % 2 === 0)
    const ai = { context: { map: { grid: cells, size: n - 1 } } },
      before = new ReferenceNavigation(),
      after = new AIStrategy(ai)
    before.ai = ai
    const start = cells[Math.floor(rand() * n)][Math.floor(rand() * n)],
      goal = cells[Math.floor(rand() * n)][Math.floor(rand() * n)]
    for (const cap of [0, 1, 2, 7, 80, 320]) {
      assert.equal(after.getWaterClusterSize(start, cells, cap), before.getWaterClusterSize(start, cells, cap))
      assert.equal(after.isReachableWaterTarget(start, goal, cap), before.isReachableWaterTarget(start, goal, cap))
    }
    assert.deepEqual(after.getLandAccessDiagnostic(start, goal), before.getLandAccessDiagnostic(start, goal))
    goal.solid = !goal.solid
    assert.equal(after.isReachableWaterTarget(start, goal), before.isReachableWaterTarget(start, goal))
  }
})

test('spatial scores preserve insertion-order ties and worker load penalties', () => {
  const { SpatialIndex } = load(app('lib/SpatialIndex.ts'))
  const rand = random(412)
  const values = Array.from({ length: 1500 }, (_, id) => ({
    id,
    i: Math.floor(rand() * 200) - 100,
    j: Math.floor(rand() * 200) - 100,
  }))
  const index = new SpatialIndex(values),
    loads = new Map()
  for (let sample = 0; sample < 100; sample++) {
    const point = { i: Math.floor(rand() * 200) - 100, j: Math.floor(rand() * 200) - 100 }
    for (const limit of [10, Infinity]) {
      let best = null,
        score = Infinity
      for (const value of values) {
        const next = Math.abs(point.i - value.i) + Math.abs(point.j - value.j) + (loads.get(value) || 0) * 8
        if (next < score) {
          score = next
          best = value
        }
      }
      assert.equal(
        index.bestManhattan(point, v => (loads.get(v) || 0) * 8, limit),
        score <= limit ? best : null
      )
    }
    const best = index.bestManhattan(point, v => (loads.get(v) || 0) * 8)
    loads.set(best, (loads.get(best) || 0) + 1)
  }
})

test('atlas caches preserve duplicate frame selection, replacement and array independence', () => {
  const { getTextureByFrame } = load(app('lib/graphics/textures.ts'), { 'pixi.js': { Texture: class {} } })
  const { getAtlasFrames } = load(app('lib/graphics/frameCache.ts'))
  let textures = { '002_second': { id: 2 }, '001_first': { id: 1 }, '001_duplicate': { id: 3 } }
  const assets = { cache: { get: () => ({ textures, data: { frames: {} } }) } }
  assert.equal(getTextureByFrame('atlas', 1, assets).id, 1)
  const frames = getAtlasFrames(textures)
  frames.reverse()
  frames.pop()
  assert.deepEqual(
    getAtlasFrames(textures).map(t => t.id),
    [1, 3, 2]
  )
  textures = { '001_new': { id: 4 } }
  assert.equal(getTextureByFrame('atlas', 1, assets).id, 4)
  assert.throws(() => getTextureByFrame('atlas', 'invalid', assets), /not found/)
})

test('empty cell collections stay lazy when copying and preserve shared occupants when allocated', () => {
  const { RuntimeCell } = load(app('classes/cell/RuntimeCell.ts'), {
    '../../lib': { updateInstanceRenderVisibility: () => {} },
    '../../constants': constants,
    './CellFog': { CellFog: class {} },
  })
  const context = { map: {}, player: { views: { isViewed: () => true } } }
  const source = new RuntimeCell({ context, i: 0, j: 0, x: 0, y: 0, z: 0, zIndex: 0, type: 'Grass' })
  const copy = new RuntimeCell(source)
  copy.updateVisible()
  assert.equal(source.peekViewBy(), undefined)
  assert.equal(copy.peekViewBy(), undefined)
  assert.equal(copy.peekCorpses(), undefined)
  const unit = { label: 'unit' }
  source.viewBy.add(unit)
  source.corpses.add(unit)
  const allocatedCopy = new RuntimeCell(source)
  assert.equal(allocatedCopy.viewBy, source.viewBy)
  assert.equal(allocatedCopy.corpses, source.corpses)
})
