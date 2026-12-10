const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const app = file => path.join(__dirname, '../app', file)
const constants = {
  ...load(app('constants/entities.ts')),
  ...load(app('constants/sounds.ts')),
  CELL_WIDTH: 64,
  CELL_HEIGHT: 32,
  CELL_DEPTH: 16,
  BUCKET_SIZE: 8,
  SHEET_TYPES: { standing: 'standingSheet', walking: 'walkingSheet', action: 'actionSheet', harvest: 'harvestSheet' },
  MENU_INFO_IDS: {},
}
const mocks = { '../constants': constants, '../../constants': constants }
const maths = load(app('lib/maths.ts'), mocks)
const movement = load(app('lib/grid/movement.ts'), mocks)
const queries = load(app('lib/grid/queries.ts'), mocks)
const combat = load(app('lib/combat.ts'), mocks)
const visibility = load(app('lib/grid/visibility.ts'), {
  ...mocks,
  '../../services/FogOfWar': { updateVisibility() {} },
})
const lib = {
  ...maths,
  ...movement,
  ...queries,
  ...combat,
  ...visibility,
  ...load(app('lib/grid/cells.ts')),
  canUpdateMinimap: () => false,
  getInstanceZIndex: () => 0,
  getWorkWithLoadingType: () => null,
  onSpriteLoopAtFrame() {},
  playAudibleSoundCue() {},
  playSoundCue() {},
  playerCanSeeInstance: () => true,
}
const unitMocks = {
  ...mocks,
  '../../lib': lib,
  'pixi.js': { Assets: { cache: { get: () => null } } },
  '../Projectile': { Projectile: class {} },
  '../../lib/lang': { t: value => value },
  '../../lib/buildings/towers': {},
}
const { UnitMovement } = load(app('classes/unit/UnitMovement.ts'), unitMocks)
const { UnitCommands } = load(app('classes/unit/UnitCommands.ts'), unitMocks)
const { UnitActions } = load(app('classes/unit/UnitActions.ts'), unitMocks)
const { UnitCombat } = load(app('classes/unit/UnitCombat.ts'), unitMocks)
const { AnimalCombat } = load(app('classes/animal/AnimalCombat.ts'), unitMocks)
const { ACTION_TYPES: A, WORK_TYPES: W, UNIT_TYPES: U, FAMILY_TYPES: F } = constants

// Rendering and clocks are replaced; action conditions, commands, transitions,
// spatial searches and A* all use the production implementations.
function world() {
  const map = {
    grid: Array.from({ length: 20 }, (_, i) =>
      Array.from({ length: 20 }, (_, j) => ({
        i,
        j,
        x: i * 32 - j * 32,
        y: (i + j) * 16,
        z: 0,
        category: 'Land',
        solid: false,
        has: null,
        corpses: new Set(),
        place(entity) {
          this.has = entity
        },
      }))
    ),
    instanceBuckets: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => [])),
    revealEverything: true,
    addChild() {},
    updateInstanceBucket() {},
  }
  const owner = {
    label: 'player',
    isPlayed: true,
    buildings: [],
    food: 0,
    config: { buildings: { Granary: { accept: ['wheat', 'berry'] }, StoragePit: { accept: ['meat', 'wood'] } } },
    isEnemy: other => other?.label === 'enemy',
  }
  let sequence = 0
  function entity(i, j, props = {}) {
    const cell = map.grid[i][j]
    const value = {
      i,
      j,
      x: cell.x,
      y: cell.y,
      label: `entity-${sequence++}`,
      size: 1,
      hitPoints: 20,
      totalHitPoints: 20,
      quantity: 50,
      owner,
      family: F.resource,
      type: 'Berrybush',
      isDead: false,
      isDestroyed: false,
      die() {
        this.hitPoints = 0
        this.isDead = true
      },
      ...props,
    }
    cell.has = value
    cell.solid = true
    map.instanceBuckets[Math.floor(i / 8)][Math.floor(j / 8)].push(value)
    return value
  }
  function unit(i, j, props = {}) {
    const value = entity(i, j, {
      family: F.unit,
      type: U.villager,
      work: W.hunter,
      sight: 6,
      huntRange: 4,
      path: [],
      loading: 0,
      loadingMax: { meat: 10, berry: 10, wheat: 10 },
      gatheringRate: { hunter: 1, farmer: 1, forager: 1 },
      buildQueue: [],
      parent: map,
      speed: 10,
      sprite: {
        playing: true,
        play() {
          this.playing = true
        },
        stop() {
          this.playing = false
        },
      },
      context: { map, menu: { updateTopbar() {} }, controls: { instanceIsAudible: () => false } },
      ...props,
    })
    value.currentCell = map.grid[i][j]
    const components = [new UnitMovement(value), new UnitCommands(value), new UnitActions(value), new UnitCombat(value)]
    for (const component of components) {
      for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(component))) {
        if (name !== 'constructor') value[name] = component[name].bind(component)
      }
    }
    value.unitCombat = components[3]
    value.getActionCondition = (target, action = value.action) => combat.getActionCondition(value, target, action)
    value.setDest = target => {
      value.dest = target
      value.realDest = { ...target }
    }
    value.handleChangeDest = () => {
      if (value.dest?.isUsedBy === value) value.dest.isUsedBy = null
    }
    value.stopInterval = () => {
      value.tick = null
    }
    value.startInterval = (callback, _time, immediate = true) => {
      value.tick = callback
      if (immediate) callback()
    }
    value.setTextures = sheet => {
      value.currentSheet = sheet
      value.sprite.onLoop = undefined
    }
    value.setPath = cells => {
      if (!cells.length) return value.stop()
      value.path = cells
      value.inactif = false
      value.setTextures(constants.SHEET_TYPES.walking)
    }
    value.stop = () => {
      value.handleChangeDest()
      value.stopInterval()
      value.path = []
      value.dest = null
      value.action = null
      value.inactif = true
      value.setTextures(constants.SHEET_TYPES.standing)
    }
    value.sendTo = (target, action) => value.sendToEvt(target, action)
    value.updateInterfaceLoading = () => {}
    return value
  }
  function step(value) {
    const next = value.path.at(-1)
    assert.ok(next, 'unit should still have a path')
    value.x = next.x
    value.y = next.y
    value.moveToPath()
  }
  function arrive(value) {
    let remaining = 100
    while (value.path.length && remaining-- > 0) step(value)
    assert.ok(remaining > 0, 'movement must terminate')
  }
  return { map, owner, entity, unit, step, arrive }
}

test('three hunters keep the same carcass when two are firing and the third is still approaching', () => {
  const w = world()
  const gazelle = w.entity(9, 8, { family: F.animal, type: 'Gazelle' })
  const hunters = [w.unit(6, 8), w.unit(6, 9), w.unit(0, 8)]
  for (const hunter of hunters) hunter.sendToHunt(gazelle, true)
  assert.equal(typeof hunters[0].sprite.onLoop, 'function')
  assert.equal(typeof hunters[1].sprite.onLoop, 'function')
  assert.ok(hunters[2].path.length)
  // The prey flees after the orders were issued, then dies outside the last hunter's sight.
  w.map.grid[9][8].has = null
  w.map.grid[9][8].solid = false
  Object.assign(gazelle, { i: 10, j: 8, x: w.map.grid[10][8].x, y: w.map.grid[10][8].y })
  w.map.grid[10][8].has = gazelle
  w.map.grid[10][8].solid = true
  gazelle.die()
  hunters[0].sprite.onLoop()
  hunters[1].sprite.onLoop()
  w.step(hunters[2])
  for (const hunter of hunters) {
    assert.equal(hunter.action, A.takemeat)
    assert.equal(hunter.dest, gazelle)
    w.arrive(hunter)
    assert.equal(hunter.dest, gazelle)
    assert.equal(typeof hunter.tick, 'function')
    hunter.tick()
    assert.equal(hunter.loading, 1)
  }
})

test('arrival and active construction both continue with the completed farm', () => {
  for (const phase of ['moving', 'arriving', 'working']) {
    const w = world()
    const farm = w.entity(10, 10, { family: F.building, type: 'Farm', isBuilt: false })
    const builder = w.unit(phase === 'moving' ? 0 : 9, 10, { work: W.builder })
    builder.sendToBuilding(farm)
    farm.isBuilt = true
    if (phase === 'moving') w.step(builder)
    else if (phase === 'arriving') builder.getAction(A.build)
    else builder.tick()
    assert.equal(builder.action, A.farm, phase)
    assert.equal(builder.dest, farm, phase)
    w.arrive(builder)
    assert.equal(farm.isUsedBy, builder)
  }
})

test('finishing a building keeps the remaining construction queue ahead of farming', () => {
  const w = world()
  const farm = w.entity(10, 10, { family: F.building, type: 'Farm', isBuilt: false })
  const house = w.entity(12, 12, { family: F.building, type: 'House', isBuilt: false })
  const builder = w.unit(0, 10, { work: W.builder })
  builder.sendToBuildingQueue([farm, house])
  builder.sendTo = () => assert.fail('automatic queue continuation must bypass delayed public orders')
  farm.isBuilt = true
  w.step(builder)
  assert.equal(builder.action, A.build)
  assert.equal(builder.dest, house)
  assert.deepEqual(builder.buildQueue, [house])
})

test('a resource depleted during travel is replaced without finishing the obsolete path', () => {
  const w = world()
  const depleted = w.entity(12, 10)
  const nearby = w.entity(1, 10)
  const worker = w.unit(0, 10, { work: W.forager })
  worker.sendToBerrybush(depleted, true)
  depleted.quantity = 0
  w.step(worker)
  assert.equal(worker.dest, nearby)
  assert.equal(worker.path.length, 0)
  assert.equal(typeof worker.tick, 'function')
})

test('a target already in reach remains usable even with no free approach cells', () => {
  const w = world()
  const berries = w.entity(10, 10)
  const worker = w.unit(9, 10, { work: W.forager, action: A.forageberry })
  for (const cell of lib.getCellsAroundPoint(10, 10, w.map.grid, 1)) cell.solid = true
  assert.deepEqual(lib.getInstanceClosestFreeCellPath(worker, berries, w.map), [])
  worker.affectNewDest()
  assert.equal(worker.dest, berries)
  assert.equal(worker.path.length, 0)
  assert.equal(typeof worker.tick, 'function')
})

test('unreachable targets outside action range are not confused with an empty valid path', () => {
  const w = world()
  const berries = w.entity(10, 10)
  const worker = w.unit(6, 10, { work: W.forager, action: A.forageberry })
  for (const cell of lib.getCellsAroundPoint(10, 10, w.map.grid, 1)) cell.solid = true
  worker.affectNewDest()
  assert.equal(worker.inactif, true)
  assert.equal(worker.dest, null)
})

test('attack, healing and conversion can acquire targets in range without a route to contact', () => {
  for (const action of [A.attack, A.heal, A.convert]) {
    const w = world()
    const target = w.entity(10, 10, {
      family: F.unit,
      type: U.clubman,
      hitPoints: 5,
      owner: action === A.heal ? w.owner : { label: 'enemy' },
    })
    const unit = w.unit(6, 10, {
      type: action === A.attack ? U.bowman : U.priest,
      work: action === A.attack ? W.attacker : W.healer,
      action,
      range: 5,
      pierceAttack: 3,
    })
    for (const cell of lib.getCellsAroundPoint(10, 10, w.map.grid, 1)) cell.solid = true
    unit.affectNewDest()
    assert.equal(unit.dest, target, action)
    assert.equal(unit.action, action)
    assert.equal(unit.path.length, 0)
    assert.equal(unit.currentSheet, constants.SHEET_TYPES.action)
  }
})

test('a lost depot is replaced while preserving cargo and the resource to return to', () => {
  const w = world()
  const resource = w.entity(0, 11)
  const oldDepot = w.entity(10, 10, { family: F.building, type: 'Granary', isBuilt: true })
  const depot = w.entity(5, 10, { family: F.building, type: 'Granary', isBuilt: true })
  const worker = w.unit(0, 10, { work: W.forager, loading: 10, loadingType: 'berry', dest: resource })
  w.owner.buildings = [oldDepot]
  worker.sendToDelivery()
  oldDepot.die()
  w.owner.buildings.push(depot)
  w.step(worker)
  assert.equal(worker.dest, depot)
  assert.equal(worker.previousDest, resource)
  assert.equal(worker.loading, 10)
  w.arrive(worker)
  assert.equal(w.owner.food, 10)
  assert.equal(worker.dest, resource)
  assert.equal(worker.action, A.forageberry)
})

test('delivery stops with cargo intact if no usable depot remains', () => {
  const w = world()
  const depot = w.entity(10, 10, { family: F.building, type: 'Granary', isBuilt: true })
  const worker = w.unit(0, 10, { loading: 10, loadingType: 'berry' })
  w.owner.buildings = [depot]
  worker.sendToDelivery()
  depot.die()
  w.step(worker)
  assert.equal(worker.inactif, true)
  assert.equal(worker.loading, 10)
})

test('a new manual move cancels the hunt even if the prey then dies', () => {
  const w = world()
  const gazelle = w.entity(10, 10, { family: F.animal })
  const hunter = w.unit(0, 10)
  hunter.sendToHunt(gazelle, true)
  hunter.sendToEvt(w.map.grid[0][15], null)
  gazelle.die()
  w.arrive(hunter)
  assert.equal(hunter.i, 0)
  assert.equal(hunter.j, 15)
  assert.equal(hunter.inactif, true)
})

test('boarding stops if the transport dies or fills up while the passenger approaches', () => {
  for (const reason of ['dead', 'full']) {
    const w = world()
    const boat = w.entity(10, 10, { family: F.unit, category: 'Boat', transportCapacity: 1, transportedUnits: [] })
    const passenger = w.unit(0, 10)
    passenger.sendToEvt(boat, A.loadTransport)
    if (reason === 'dead') boat.die()
    else boat.transportedUnits.push({ isDead: false })
    w.step(passenger)
    assert.equal(passenger.inactif, true, reason)
    assert.equal(passenger.dest, null)
  }
})

test('aggressive animals can select an adjacent victim without requiring another free cell', () => {
  const w = world()
  const victim = w.entity(10, 10, { family: F.unit, owner: { label: 'enemy' } })
  const animal = w.unit(9, 10, { family: F.animal, type: 'Lion', strategy: 'attack', action: A.attack, meleeAttack: 3 })
  for (const cell of lib.getCellsAroundPoint(10, 10, w.map.grid, 1)) cell.solid = true
  new AnimalCombat(animal).affectNewDest()
  assert.equal(animal.dest, victim)
  assert.equal(animal.path.length, 0)
})

test('a hunter arriving after the killing blow resolves death before choosing another target', () => {
  const w = world()
  const gazelle = w.entity(10, 10, { family: F.animal })
  const otherCarcass = w.entity(9, 9, { family: F.animal, isDead: true, hitPoints: 0 })
  const hunter = w.unit(8, 10)
  hunter.sendToHunt(gazelle, true)
  gazelle.hitPoints = 0
  hunter.getAction(A.hunt)
  assert.equal(gazelle.isDead, true)
  assert.equal(hunter.dest, gazelle)
  assert.notEqual(hunter.dest, otherCarcass)
  assert.equal(hunter.action, A.takemeat)
})

test('combat and support units abandon invalid targets during travel', () => {
  for (const action of [A.attack, A.heal, A.convert]) {
    const w = world()
    const old = w.entity(12, 10, {
      family: F.unit,
      type: U.clubman,
      hitPoints: 5,
      owner: action === A.heal ? w.owner : { label: 'enemy' },
    })
    const next = w.entity(3, 10, { family: F.unit, type: U.clubman, hitPoints: 5, owner: old.owner })
    const unit = w.unit(0, 10, {
      type: action === A.attack ? U.bowman : U.priest,
      work: action === A.attack ? W.attacker : W.healer,
      range: 4,
      pierceAttack: 3,
    })
    unit.sendToEvt(old, action)
    if (action === A.attack) old.die()
    else if (action === A.heal) old.hitPoints = old.totalHitPoints
    else old.owner = w.owner
    w.step(unit)
    assert.equal(unit.dest, next, action)
    assert.equal(unit.path.length, 0)
    assert.equal(unit.action, action)
  }
})

test('a converted depot cannot receive delivery and an unreachable replacement is skipped', () => {
  const w = world()
  const resource = w.entity(0, 11)
  const old = w.entity(12, 10, { family: F.building, type: 'Granary', isBuilt: true })
  const blocked = w.entity(5, 10, { family: F.building, type: 'Granary', isBuilt: true })
  const replacement = w.entity(7, 15, { family: F.building, type: 'Granary', isBuilt: true })
  const worker = w.unit(0, 10, { work: W.forager, loading: 10, loadingType: 'berry', dest: resource })
  w.owner.buildings = [old]
  worker.sendToDelivery()
  old.owner = { label: 'enemy' }
  for (const cell of lib.getCellsAroundPoint(blocked.i, blocked.j, w.map.grid, 1)) cell.solid = true
  w.owner.buildings = [blocked, replacement]
  w.step(worker)
  assert.equal(worker.dest, replacement)
  assert.equal(worker.previousDest, resource)
  assert.equal(worker.loading, 10)
})

test('a manual move cancels a pending construction retry', () => {
  const w = world()
  const house = w.entity(10, 10, { family: F.building, type: 'House', isBuilt: false })
  const builder = w.unit(0, 10, { work: W.builder })
  let retry
  builder.context.scheduler = {
    addOneShot: callback => {
      retry = callback
    },
  }
  builder.sendToBuildingQueue([house])
  builder.affectNewDest()
  assert.equal(typeof retry, 'function')
  builder.sendToEvt(w.map.grid[0][15], null)
  w.arrive(builder)
  retry()
  assert.equal(builder.inactif, true)
  assert.equal(builder.action, null)
  assert.deepEqual(builder.buildQueue, [])
})
