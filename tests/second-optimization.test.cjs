const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { Container } = require('pixi.js')
const load = require('./helpers/load-ts.cjs')
const app = file => path.join(__dirname, '../app', file)

test('child label index follows Pixi attachment, removal, destruction and duplicate ordering', () => {
  const { ChildLabelIndex } = load(app('lib/ChildLabelIndex.ts'))
  const host = new Container(),
    other = new Container()
  const children = Array.from({ length: 100 }, (_, id) => {
    const child = new Container()
    child.label = `entity-${id}`
    host.addChild(child)
    return child
  })
  const original = host.getChildByLabel.bind(host)
  let scans = 0
  host.getChildByLabel = label => {
    scans++
    return original(label)
  }
  const index = new ChildLabelIndex(host)
  for (const child of children) assert.equal(index.get(child.label), child)
  assert.equal(scans, 0, 'unique identifiers must not scan the scene')
  other.addChild(children[1])
  assert.equal(index.get('entity-1'), null)
  host.addChild(children[1])
  assert.equal(index.get('entity-1'), children[1])
  const duplicate = new Container()
  duplicate.label = 'entity-2'
  host.addChildAt(duplicate, 0)
  assert.equal(index.get('entity-2'), original('entity-2'))
  host.setChildIndex(duplicate, host.children.length - 1)
  assert.equal(index.get('entity-2'), original('entity-2'))
  children[2].destroy()
  assert.equal(index.get('entity-2'), duplicate)
  host.removeChildren()
  assert.equal(index.get('entity-99'), null)
  host.addChild(children[99])
  assert.equal(index.get('entity-99'), children[99])
  index.destroy()
  assert.equal(host.listenerCount('childAdded'), 0)
  assert.equal(host.listenerCount('childRemoved'), 0)
  host.destroy({ children: true })
  other.destroy({ children: true })
})

test('owner unit index retains embarked units and refreshes conversion, replacement and liveness', () => {
  const mocks = Object.fromEntries(
    [
      'pixi.js',
      '../../lib',
      '../building',
      '../unit',
      '../../constants',
      '../../config/playerConfig',
      '../../lib/uiSound',
      '../../services/VisionGrid',
      '../../lib/buildings/walls',
      '../../lib/buildings/towers',
    ].map(key => [key, {}])
  )
  const { Player } = load(app('classes/players/Player.ts'), mocks)
  const owner = Object.create(Player.prototype),
    nextOwner = Object.create(Player.prototype)
  const soldier = { label: 'soldier', isDead: false, isDestroyed: false, parent: {} }
  const second = { label: 'soldier', isDead: false, isDestroyed: false }
  owner.units = [soldier, second]
  nextOwner.units = []
  owner.unitCollectionVersion = nextOwner.unitCollectionVersion = 0
  assert.equal(owner.getLivingUnitByLabel('soldier'), soldier)
  soldier.parent = null
  soldier.loadedInTransport = {}
  assert.equal(owner.getLivingUnitByLabel('soldier'), soldier)
  soldier.isDead = true
  assert.equal(owner.getLivingUnitByLabel('soldier'), second)
  soldier.isDead = false
  owner.units.splice(0, 1)
  owner.invalidateUnitIndex()
  nextOwner.units.push(soldier)
  nextOwner.invalidateUnitIndex()
  assert.equal(owner.getLivingUnitByLabel('soldier'), second)
  assert.equal(nextOwner.getLivingUnitByLabel('soldier'), soldier)
  const replacement = { label: 'replacement' }
  nextOwner.units.splice(0, 1, replacement)
  nextOwner.invalidateUnitIndex()
  assert.equal(nextOwner.getLivingUnitByLabel('soldier'), undefined)
  assert.equal(nextOwner.getLivingUnitByLabel('replacement'), replacement)
  nextOwner.units = [soldier]
  assert.equal(nextOwner.getLivingUnitByLabel('soldier'), soldier)
})

test('cached camera coverage matches the original ordered sampling and detects in-place cell replacement', () => {
  let zoom = 1
  const { CameraController } = load(app('controllers/CameraController.ts'), {
    '../lib': {},
    '../constants': { CELL_WIDTH: 64, CELL_HEIGHT: 32 },
    '../lib/settings': { getCameraZoom: () => zoom },
  })
  let lazyReads = 0,
    refreshed = 0
  const makeCell = (i, j) => ({
    i,
    j,
    peekCorpses: () => undefined,
    get corpses() {
      lazyReads++
      return new Set()
    },
    updateVisible: () => refreshed++,
  })
  const map = {
    size: 30,
    grid: Array.from({ length: 31 }, (_, i) => Array.from({ length: 31 }, (_, j) => makeCell(i, j))),
    updateRenderChunks: () => {},
  }
  const screen = { width: 640, height: 480 }
  const camera = new CameraController({ map, app: { screen }, player: { views: {} } })
  const expected = () => {
    const v = camera.getViewportRect(),
      cells = new Set()
    for (let x = Math.floor(v.visibleLeft - 64); x <= Math.floor(v.visibleLeft + v.visibleWidth + 64); x += 32) {
      for (let y = Math.floor(v.visibleTop - 64); y <= Math.floor(v.visibleTop + v.visibleHeight + 64); y += 16) {
        const i = Math.min(Math.max(Math.round(x / 64 + y / 32), 0), map.size)
        const j = Math.min(Math.max(Math.round(y / 32 - x / 64), 0), map.size)
        if (map.grid[i]?.[j]) cells.add(map.grid[i][j])
      }
    }
    return [...cells]
  }
  for (let iteration = 0; iteration < 45; iteration++) {
    camera.camera = { x: iteration * 17.3 - 350, y: iteration * 11.7 - 150 }
    zoom = [0.5, 1, 1.5][iteration % 3]
    screen.width = 400 + iteration * 3
    camera.updateVisibleCells()
    assert.deepEqual([...camera.visibleCells], expected())
    const cached = camera.visibleCells
    const cell = cached.values().next().value
    cell.has = { visible: true }
    const before = refreshed
    camera.updateVisibleCells()
    assert.equal(camera.visibleCells, cached)
    assert.ok(refreshed > before, 'occupants must refresh even with a stationary camera')
    const replacement = makeCell(cell.i, cell.j)
    map.grid[cell.i][cell.j] = replacement
    camera.updateVisibleCells()
    assert.deepEqual([...camera.visibleCells], expected())
    assert.equal(cell.has.visible, false)
    assert.ok(camera.visibleCells.has(replacement))
  }
  map.grid = map.grid.map(row => row.map(cell => makeCell(cell.i, cell.j)))
  camera.updateVisibleCells()
  assert.deepEqual([...camera.visibleCells], expected())
  assert.equal(lazyReads, 0)
})

test('spatial terrain distribution preserves all intersections and draw order', () => {
  const { partitionBounds } = load(app('lib/graphics/partitionBounds.ts'))
  const { rectangleIntersectsViewport } = load(app('lib/graphics/chunkCulling.ts'))
  let seed = 43
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  for (let trial = 0; trial < 100; trial++) {
    const areas = Array.from({ length: 20 }, () => ({
      minX: random() * 600 - 300,
      minY: random() * 400 - 200,
      width: 32 + random() * 200,
      height: 32 + random() * 150,
    }))
    const draws = Array.from({ length: 300 }, (_, id) => ({
      id,
      bounds: {
        minX: random() * 1200 - 600,
        minY: random() * 1000 - 500,
        width: random() * 350,
        height: random() * 300,
      },
    }))
    for (const area of areas)
      draws.push({ id: draws.length, bounds: { minX: area.minX + area.width, minY: area.minY, width: 0, height: 0 } })
    const expected = areas.map(area =>
      draws.filter(draw =>
        rectangleIntersectsViewport(draw.bounds, {
          visibleLeft: area.minX,
          visibleTop: area.minY,
          visibleWidth: area.width,
          visibleHeight: area.height,
        })
      )
    )
    assert.deepEqual(partitionBounds(draws, areas), expected)
  }
})
