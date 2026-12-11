const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const app = file => path.join(__dirname, '../app', file)
const constants = {
  CELL_WIDTH: 64,
  FAMILY_TYPES: { unit: 'unit', building: 'building' },
  PLAYER_TYPES: {},
  WORK_TYPES: { forager: 'forager', hunter: 'hunter', fisher: 'fisher', farmer: 'farmer' },
}
const { instancesDistance } = load(app('lib/maths.ts'), { '../constants': constants })
const { AI } = load(app('classes/players/AIPlayer.ts'), {
  './Player': { Player: class {} },
  '../../lib': { instancesDistance },
  '../../constants': constants,
  '../../ai/AIStrategy': {},
  '../../ai/AIEconomy': {},
  '../../ai/AICommander': {},
  '../../ai/unitGroups': {},
})

test('building index preserves order, copies, duplicate types and invalidates after replacement or upgrade', () => {
  const ai = Object.create(AI.prototype)
  const a = { type: 'House' },
    b = { type: 'Barracks' },
    c = { type: 'House' }
  ai.buildings = [a, b, c]
  ai.buildingCollectionVersion = 0
  assert.deepEqual(ai.buildingsByTypes(['House', 'Barracks', 'House']), [a, b, c])
  ai.buildingsByTypes(['House']).pop()
  assert.deepEqual(ai.buildingsByTypes(['House']), [a, c])
  b.type = 'House'
  ai.buildingCollectionVersion++
  assert.deepEqual(ai.buildingsByTypes(['House']), [a, b, c])
  const d = { type: 'Temple' }
  ai.buildings.splice(1, 1, d)
  ai.buildingCollectionVersion++
  assert.deepEqual(ai.buildingsByTypes(['House', 'Temple']), [a, d, c])
  ai.buildings = [d, a]
  assert.deepEqual(ai.buildingsByTypes(['House', 'Temple']), [d, a])
})

test('danger index tracks remembered positions, expiry, visibility refresh and removal', () => {
  const ai = Object.create(AI.prototype)
  let now = 100,
    visible = true
  ai.getNow = () => now
  ai.isEnemy = () => true
  ai.views = { isVisible: () => visible }
  ai.enemyUnitMemory = new Map()
  ai.enemyBuildingMemory = new Map()
  const enemy = { label: 'enemy', family: 'unit', type: 'Soldier', i: 8, j: 8, hitPoints: 100 }
  ai.rememberEnemy(enemy)
  assert.equal(ai.isKnownLocationSafe({ i: 0, j: 0 }), false)
  enemy.i = enemy.j = 100
  visible = false
  ai._refreshEnemyMemory(ai.enemyUnitMemory)
  assert.equal(ai.isKnownLocationSafe({ i: 0, j: 0 }), false)
  assert.equal(ai.isKnownLocationSafe({ i: 100, j: 100 }), true)
  now += 20001
  assert.equal(ai.isKnownLocationSafe({ i: 0, j: 0 }), true)
  visible = true
  ai._refreshEnemyMemory(ai.enemyUnitMemory)
  assert.equal(ai.isKnownLocationSafe({ i: 100, j: 100 }), false)
  enemy.isDead = true
  ai._refreshEnemyMemory(ai.enemyUnitMemory)
  assert.equal(ai.isKnownLocationSafe({ i: 100, j: 100 }), true)
  ai.rememberEnemy({ ...enemy, isDead: false, family: 'building' })
  now += 100000
  assert.equal(ai.isKnownLocationSafe({ i: 100, j: 100 }), false)
})

test('resource index rebuilds when assignment callbacks deplete or discover nodes', () => {
  const { RevisionSet } = load(app('lib/RevisionSet.ts'))
  const { AIEconomy } = load(app('ai/AIEconomy.ts'), {
    '../constants': constants,
    '../lib': {},
    '../lib/RevisionSet': { RevisionSet },
  })
  const economy = new AIEconomy({})
  const a = { i: 0, j: 0 },
    b = { i: 2, j: 0 },
    c = { i: 1, j: 0 }
  const villagers = Array.from({ length: 3 }, () => ({ i: 0, j: 0 }))
  const resources = new RevisionSet([a, b])
  const selected = []
  const count = economy.assignVillagersToResource(villagers, [], resources, 3, (_, node) => {
    selected.push(node)
    resources.delete(node)
    if (node === a) resources.add(c)
  })
  assert.equal(count, 3)
  assert.deepEqual(selected, [a, c, b])
  assert.equal(villagers.length, 0)
})

test('sparse vision serialization preserves exploration, viewer order and restoration', () => {
  const { VisionGrid } = load(app('services/VisionGrid.ts'))
  const saved = [[], [{ viewed: true, viewBy: ['alpha', 'beta', 'alpha'] }]]
  for (const reveal of [false, true]) {
    const views = new VisionGrid(5, saved, null, reveal)
    const expected = Array.from({ length: 6 }, (_, i) =>
      Array.from({ length: 6 }, (_, j) => {
        const cell = {}
        if (reveal || (i === 1 && j === 0)) cell.viewed = true
        if (i === 1 && j === 0) cell.viewBy = ['alpha', 'beta']
        return cell
      })
    )
    assert.deepEqual(views.toJSON(), expected)
    views.restoreViewers(label => (label === 'alpha' ? { label } : null))
    expected[1][0].viewBy = ['alpha']
    assert.deepEqual(views.toJSON(), expected)
    assert.equal(views.visibleCount[views.index(1, 0)], 1)
  }
})

test('cached sight disks preserve cell order, shared vision, edge clipping and death cleanup', () => {
  const { VisionGrid } = load(app('services/VisionGrid.ts'))
  const { updateVisibility } = load(app('services/FogOfWar.ts'), { '../constants': constants })
  const events = []
  const owner = { views: new VisionGrid(40), cellViewed: 0 }
  const ally = { views: new VisionGrid(40), cellViewed: 0 }
  owner.visiblePlayers = () => [owner, ally]
  const grid = Array.from({ length: 41 }, (_, i) =>
    Array.from({ length: 41 }, (_, j) => ({
      i,
      j,
      viewBy: new Set(),
      setFog: () => events.push(['hide', i, j]),
      updateVisible: () => {},
      removeFog: () => events.push(['show', i, j]),
    }))
  )
  const unit = { label: 'scout', i: 0, j: 0, owner, context: { map: { grid }, player: ally } }
  let previous = new Set()
  for (const [i, j, sight, isDead] of [
    [0, 0, 7],
    [8, 8, 7],
    [8, 8, 3],
    [40, 40, 5],
    [20, 20, 60],
    [20, 20, 60, true],
  ]) {
    Object.assign(unit, { i, j, sight, isDead })
    const next = new Set()
    if (!isDead)
      for (let x = Math.max(i - sight, 0); x <= Math.min(i + sight, 40); x++) {
        for (let y = Math.max(j - sight, 0); y <= Math.min(j + sight, 40); y++) {
          if ((x - i) ** 2 + (y - j) ** 2 <= sight ** 2) next.add(owner.views.index(x, y))
        }
      }
    const expected = []
    for (const cell of previous) if (!next.has(cell)) expected.push(['hide', ...owner.views.coordinates(cell)])
    for (const cell of next) if (!previous.has(cell)) expected.push(['show', ...owner.views.coordinates(cell)])
    events.length = 0
    updateVisibility(unit)
    assert.deepEqual([...unit.visibleCells], [...next])
    assert.deepEqual(events, expected)
    assert.deepEqual(owner.views.visibleCount, ally.views.visibleCount)
    assert.equal(
      [...ally.views.visibleCount].reduce((sum, count) => sum + count, 0),
      next.size
    )
    previous = next
  }
})

test('minimap skips unchanged layers but redraws moves, visibility, color and dimensions', () => {
  const operations = []
  const context = { clearRect: (...args) => operations.push(['clear', ...args]) }
  const canvas = { width: 234, height: 117, getContext: () => context }
  const { MinimapManager } = load(app('ui/MinimapManager.ts'), {
    '../constants': constants,
    '../lib': {
      throttle: fn => fn,
      throttleByKey: fn => fn,
      canvasDrawRectangle: (_, ...args) => operations.push(args),
    },
  })
  let visible = true
  const resource = { i: 1, j: 1, x: 64, y: 32, color: 'green' }
  const map = { size: 128, resources: [resource], showResources: true }
  const manager = new MinimapManager({
    resourcesMinimap: canvas,
    context: { map, player: { views: { isViewed: () => visible } } },
  })
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 2)
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 2)
  resource.x++
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 4)
  resource.color = 'gold'
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 6)
  visible = false
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 7)
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 7)
  canvas.width++
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 8)
  visible = true
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, 10)
  manager.updateResourceMiniMap(resource)
  const count = operations.length
  manager.updateResourcesMiniMapEvt()
  assert.equal(operations.length, count + 2)
})
