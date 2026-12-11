const assert = require('node:assert/strict')
const test = require('node:test')
const { world, A, W, U, F, app, load, unitMocks, constants } = require('./helpers/unit-world.cjs')
const gaia = { label: 'gaia' }

function attachPixiPosition(target) {
  const { Container } = require('pixi.js')
  const container = new Container()
  container.position.set(target.x, target.y)
  for (const axis of ['x', 'y']) {
    Object.defineProperty(target, axis, {
      get: () => container[axis],
      set: value => {
        container[axis] = value
      },
      configurable: true,
    })
  }
  return container
}

test('workers resolve a destroyed visible target without reading its released Pixi position', () => {
  for (const fogEnabled of [false, true]) {
    const w = world()
    if (fogEnabled) w.enableFog()
    const oldGold = w.entity(7, 5, { type: 'Gold', owner: gaia })
    const position = attachPixiPosition(oldGold)
    const nextGold = w.entity(6, 6, { type: 'Gold', owner: gaia })
    const worker = w.unit(4, 5, { sight: 4, work: W.goldminer })
    worker.sendToGold(oldGold, true)
    w.removeTarget(oldGold)
    position.destroy()
    assert.throws(() => oldGold.x, TypeError)
    worker.updateTargetOrder()
    w.arrive(worker)
    assert.equal(worker.dest, nextGold)
    assert.equal(worker.action, A.minegold)
  }
})

test('hunting and combat search the last observation without following hidden movements', () => {
  for (const action of [A.hunt, A.attack]) {
    const w = world()
    w.enableFog()
    const target = w.entity(7, 5, {
      family: action === A.hunt ? F.animal : F.unit,
      owner: action === A.hunt ? gaia : { label: 'enemy' },
    })
    const unit = w.unit(4, 5, {
      sight: 4,
      type: action === A.hunt ? U.villager : U.clubman,
      work: action === A.hunt ? W.hunter : W.attacker,
      meleeAttack: 3,
    })
    unit.sendToEvt(target, action)
    w.moveTarget(target, 8, 5)
    w.moveTarget(target, 18, 5)
    unit.updateTargetOrder()
    assert.equal(unit.action, action)
    assert.equal(unit.searchingTarget, true)
    assert.equal(unit.dest, w.map.grid[8][5])
    w.moveTarget(target, 18, 18)
    assert.equal(unit.targetMemory.i, 8)
    assert.equal(unit.targetMemory.j, 5)
    w.arrive(unit)
    assert.equal(unit.i, 8, 'must reach the remembered point, not just firing range')
    assert.equal(unit.j, 5)
    assert.equal(unit.inactif, true)
    assert.equal(unit.targetMemory, null)
  }
})

test('a hunter reacquires a visible prey and keeps the original hunting order', () => {
  const w = world()
  w.enableFog()
  const gazelle = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  hunter.sendToHunt(gazelle, true)
  w.moveTarget(gazelle, 10, 5)
  hunter.sprite.onLoop()
  assert.equal(hunter.searchingTarget, true)
  w.arrive(hunter)
  assert.equal(hunter.dest, gazelle)
  assert.equal(hunter.action, A.hunt)
  assert.equal(hunter.searchingTarget, false)
  assert.equal(typeof hunter.sprite.onLoop, 'function')
})

test('another friendly unit supplies observations beyond the pursuer own sight', () => {
  const w = world()
  w.enableFog()
  const target = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  const scout = w.unit(12, 5, { sight: 4 })
  hunter.sendToHunt(target, true)
  w.moveTarget(target, 14, 5)
  hunter.updateTargetOrder()
  assert.equal(hunter.targetMemory.i, 14)
  assert.equal(hunter.searchingTarget, false)
  assert.equal(hunter.dest, target)
  assert.equal(hunter.destHasMoved(), true)
  scout.isDead = true
  w.map.refreshVision()
  w.moveTarget(target, 18, 18)
  hunter.updateTargetOrder()
  assert.equal(hunter.dest, w.map.grid[14][5])
})

test('unseen death and deletion do not interrupt a chase before its remembered point', () => {
  const w = world()
  w.enableFog()
  const target = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  hunter.sendToHunt(target, true)
  w.moveTarget(target, 18, 18)
  const position = attachPixiPosition(target)
  w.removeTarget(target)
  position.destroy()
  hunter.updateTargetOrder()
  assert.equal(hunter.searchingTarget, true)
  assert.equal(hunter.targetMemory.isDestroyed, false)
  w.arrive(hunter)
  assert.equal(hunter.i, 8)
  assert.equal(hunter.j, 5)
})

test('depletion outside vision preserves the return order until the old location is observed', () => {
  for (const [type, action, work, loadingType] of [
    ['Gold', A.minegold, W.goldminer, 'gold'],
    ['Stone', A.minestone, W.stoneminer, 'stone'],
    ['Tree', A.chopwood, W.woodcutter, 'wood'],
    ['Berrybush', A.forageberry, W.forager, 'berry'],
  ]) {
    const w = world()
    w.enableFog()
    const resource = w.entity(7, 5, { type, owner: gaia })
    const depot = w.entity(0, 5, {
      family: F.building,
      type: loadingType === 'berry' ? 'Granary' : 'StoragePit',
      isBuilt: true,
    })
    w.owner.buildings = [depot]
    const worker = w.unit(4, 5, { sight: 4, work })
    worker.sendToEvt(resource, action)
    worker.loading = 10
    worker.loadingType = loadingType
    worker.sendToDelivery()
    while (worker.i > 2) w.step(worker)
    assert.equal(w.owner.views.isVisible(resource.i, resource.j), false)
    w.removeTarget(resource)
    assert.equal(worker.previousTargetMemory.isDestroyed, false)
    // Completing delivery restores the memory even though the resource object is gone.
    while (worker.action === A.delivery) w.step(worker)
    assert.equal(worker.action, action, type)
    assert.equal(worker.searchingTarget, true, type)
    assert.equal(worker.loading, 0)
    assert.equal(worker.targetMemory.label, resource.label)
    w.arrive(worker)
    assert.ok(worker.i < 7, 'seeing the empty location is enough; do not walk onto it')
    assert.equal(worker.inactif, true)
  }
})

test('shared observation of depletion avoids an unnecessary return trip', () => {
  const w = world()
  w.enableFog()
  const gold = w.entity(7, 5, { type: 'Gold', owner: gaia })
  const depot = w.entity(0, 5, { family: F.building, type: 'StoragePit', isBuilt: true })
  w.owner.buildings = [depot]
  const worker = w.unit(4, 5, { sight: 4, work: W.goldminer })
  w.unit(8, 5, { sight: 4 })
  worker.sendToGold(gold, true)
  worker.loading = 10
  worker.loadingType = 'gold'
  worker.sendToDelivery()
  w.removeTarget(gold)
  assert.equal(worker.previousTargetMemory.isDestroyed, true)
  w.arrive(worker)
  assert.equal(worker.loading, 0)
  assert.equal(worker.inactif, true)
  assert.ok(worker.i <= 1)
})

test('cutting a tree does not invalidate its remaining wood', () => {
  const w = world()
  w.enableFog()
  const tree = w.entity(6, 5, { type: 'Tree', owner: gaia, hitPoints: 1 })
  const worker = w.unit(4, 5, { sight: 4, work: W.woodcutter })
  worker.sendToTree(tree, true)
  tree.hitPoints = 0
  w.map.refreshVision()
  w.arrive(worker)
  assert.equal(worker.dest, tree)
  assert.equal(worker.action, A.chopwood)
  assert.equal(typeof worker.tick, 'function')
})

test('a new order drops both the chase and its deferred return memory', () => {
  const w = world()
  w.enableFog()
  const target = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  hunter.sendToHunt(target, true)
  w.moveTarget(target, 18, 18)
  hunter.updateTargetOrder()
  hunter.rememberPreviousTarget()
  hunter.sendToEvt(w.map.grid[4][0], null)
  assert.equal(hunter.targetMemory, null)
  assert.equal(hunter.previousTargetMemory, null)
  w.arrive(hunter)
  assert.equal(hunter.j, 0)
  assert.equal(hunter.inactif, true)
})

test('a remembered target on an inaccessible tile terminates without retry recursion', () => {
  const w = world()
  w.enableFog()
  const target = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  hunter.sendToHunt(target, true)
  w.moveTarget(target, 18, 18)
  for (let j = 0; j < 20; j++) w.map.grid[6][j].solid = true
  hunter.updateTargetOrder()
  assert.equal(hunter.inactif, true)
  assert.equal(hunter.targetMemory, null)
})

test('save restoration keeps the last observation when the target no longer exists', () => {
  const w = world()
  w.enableFog()
  const target = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  hunter.sendToHunt(target, true)
  w.moveTarget(target, 18, 18)
  hunter.updateTargetOrder()
  const memory = JSON.parse(JSON.stringify(hunter.targetMemory))
  const restored = world()
  restored.enableFog()
  const unit = restored.unit(4, 5, {
    label: hunter.label,
    sight: 4,
    action: A.hunt,
    targetMemory: memory,
    dest: [8, 5, target.label],
  })
  const { processUnit } = load(app('classes/map/MapSaveRestore.ts'), unitMocks)
  processUnit(unit, restored.map)
  assert.equal(unit.dest, restored.map.grid[8][5])
  assert.equal(unit.action, A.hunt)
  restored.arrive(unit)
  assert.equal(unit.i, 8)
  assert.equal(unit.j, 5)
  assert.equal(unit.inactif, true)
})

test('a hunter that rediscovers the carcass resumes gathering it', () => {
  const w = world()
  w.enableFog()
  const gazelle = w.entity(8, 5, { family: F.animal, owner: gaia })
  const hunter = w.unit(4, 5, { sight: 4 })
  hunter.sendToHunt(gazelle, true)
  w.moveTarget(gazelle, 10, 5)
  gazelle.isDead = true
  gazelle.hitPoints = 0
  hunter.updateTargetOrder()
  assert.equal(hunter.targetMemory.isDead, false)
  w.arrive(hunter)
  assert.equal(hunter.action, A.takemeat)
  assert.equal(hunter.dest, gazelle)
  assert.equal(typeof hunter.tick, 'function')
})

test('observing a depleted mine switches to nearby visible ore of the same kind', () => {
  const w = world()
  w.enableFog()
  const oldGold = w.entity(8, 5, { type: 'Gold', owner: gaia })
  const nextGold = w.entity(6, 6, { type: 'Gold', owner: gaia })
  const worker = w.unit(4, 5, { sight: 4, work: W.goldminer })
  worker.sendToGold(oldGold, true)
  w.removeTarget(oldGold)
  worker.updateTargetOrder()
  w.arrive(worker)
  // The fallback keeps the resource type and uses only reachable nearby ore.
  assert.equal(worker.dest, nextGold)
  assert.equal(worker.action, A.minegold)
})

test('fog visibility updates record a moving target and freeze it after loss of sight', () => {
  const { VisionGrid } = load(app('services/VisionGrid.ts'))
  const { updateVisibility } = load(app('services/FogOfWar.ts'), { '../constants': constants })
  const owner = { label: 'player', views: new VisionGrid(10), cellViewed: 0 }
  const neutral = { label: 'gaia', views: new VisionGrid(10), cellViewed: 0 }
  const grid = Array.from({ length: 11 }, (_, i) =>
    Array.from({ length: 11 }, (_, j) => ({
      i,
      j,
      viewBy: new Set(),
      corpses: new Set(),
      setFog() {},
      removeFog() {},
      updateVisible() {},
    }))
  )
  const context = { map: { grid }, player: owner, players: [owner] }
  const target = { label: 'gazelle', family: F.animal, owner: neutral, i: 5, j: 3, sight: 0, context }
  const scout = { label: 'scout', owner, i: 3, j: 3, sight: 3, context }
  const memory = { label: target.label, i: 4, j: 3, x: 0, y: 0 }
  owner.views.trackTarget(memory)
  grid[5][3].has = target
  updateVisibility(scout)
  assert.equal(memory.i, 5)
  grid[5][3].has = null
  target.i = 6
  grid[6][3].has = target
  updateVisibility(target)
  assert.equal(memory.i, 6)
  grid[6][3].has = null
  target.i = 8
  grid[8][3].has = target
  updateVisibility(target)
  assert.equal(memory.i, 6)
  scout.i = 5
  updateVisibility(scout)
  assert.equal(memory.i, 8)
})

test('save validation accepts legacy orders and rejects malformed target observations', () => {
  const config = { units: { Villager: {} }, buildings: {}, resources: {}, animals: {} }
  const { validateSaveData } = load(app('serialization/SaveValidator.ts'), {
    '../constants': constants,
    'pixi.js': { Assets: { cache: { get: () => config } } },
  })
  const unit = { type: 'Villager', i: 1, j: 1 }
  const save = {
    world: { seed: 1, size: 2, mapType: 'plain' },
    camera: { x: 0, y: 0 },
    resources: [],
    animals: [],
    players: [
      {
        type: constants.PLAYER_TYPES.human,
        isPlayed: true,
        units: [unit],
        views: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({}))),
      },
    ],
  }
  assert.doesNotThrow(() => validateSaveData(save))
  const memory = {
    label: 'gazelle',
    family: F.animal,
    type: 'Gazelle',
    action: A.hunt,
    i: 2,
    j: 2,
    x: 0,
    y: 64,
    size: 1,
  }
  for (const field of ['targetMemory', 'previousTargetMemory']) {
    unit[field] = { ...memory }
    assert.doesNotThrow(() => validateSaveData(save))
    for (const change of [
      { i: 3 },
      { j: -1 },
      { x: Infinity },
      { size: '1' },
      { action: 'invalid' },
      { isDead: 'yes' },
    ]) {
      unit[field] = { ...memory, ...change }
      assert.throws(() => validateSaveData(save), /Invalid save file/)
    }
    delete unit[field]
  }
})
