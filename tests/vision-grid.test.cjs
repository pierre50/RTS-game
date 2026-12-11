const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const babel = require('@babel/core')

function loadVisionGrid() {
  const filename = path.join(__dirname, '../app/services/VisionGrid.ts')
  const source = fs.readFileSync(filename, 'utf8')
  const { code } = babel.transformSync(source, {
    filename,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }], '@babel/preset-typescript'],
  })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', code)(module, module.exports, require)
  return module.exports.VisionGrid
}

const VisionGrid = loadVisionGrid()

test('target observations update active and deferred orders only while visible', () => {
  const grid = new VisionGrid(8)
  const memory = { label: 'prey', i: 2, j: 3, x: 0, y: 0 }
  const previous = { ...memory }
  grid.trackTarget(memory)
  grid.trackTarget(previous)
  const target = { label: 'prey', i: 4, j: 4, x: 20, y: 40, size: 1, quantity: 50 }
  grid.observeTarget(target)
  assert.equal(memory.i, 2)
  grid.addViewer(4, 4, { label: 'scout' })
  grid.observeTarget(target)
  assert.equal(memory.i, 4)
  assert.deepEqual(previous, memory)
  grid.forgetTarget(previous)
  target.quantity = 0
  target.isDestroyed = true
  grid.observeTarget(target)
  assert.equal(memory.isDestroyed, true)
  assert.equal(previous.isDestroyed, false)
  target.i = 8
  grid.observeTarget(target)
  assert.equal(memory.i, 4)
  grid.observeTarget(target, true)
  assert.equal(memory.i, 8)
})

test('stores explored cells compactly and notifies only on first discovery', () => {
  const discovered = []
  const grid = new VisionGrid(511, [], (i, j) => discovered.push([i, j]))

  assert.equal(grid.length, 512 * 512)
  assert.equal(grid.explored.byteLength, 512 * 512)
  assert.equal(grid.setViewed(511, 511), true)
  assert.equal(grid.setViewed(511, 511), false)
  assert.deepEqual(discovered, [[511, 511]])
})

test('keeps overlapping viewers until the last contributor leaves', () => {
  const grid = new VisionGrid(8)
  const scout = { label: 'scout' }
  const tower = { label: 'tower' }

  grid.addViewer(4, 4, scout)
  grid.addViewer(4, 4, tower)
  assert.equal(grid.isVisible(4, 4), true)
  assert.equal(grid.visibleCount[grid.index(4, 4)], 2)

  grid.removeViewer(4, 4, scout)
  assert.equal(grid.isVisible(4, 4), true)
  grid.removeViewer(4, 4, tower)
  assert.equal(grid.isVisible(4, 4), false)
  assert.equal(grid.visibleBy.size, 0)
})

test('round-trips the existing save format and restores entity references', () => {
  const saved = Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({})))
  saved[1][2] = { viewed: true, viewBy: ['unit-1'] }
  const grid = new VisionGrid(2, saved)
  const unit = { label: 'unit-1' }

  grid.restoreViewers(label => (label === unit.label ? unit : null))
  assert.equal(grid.hasViewer(1, 2, unit), true)
  assert.deepEqual(grid.toJSON()[1][2], { viewed: true, viewBy: ['unit-1'] })
})
