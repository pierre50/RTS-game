const assert = require('node:assert/strict')
const path = require('node:path')
const load = require('./load-ts.cjs')
const app = file => path.join(__dirname, '../../app', file)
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
  playerCanSeeInstance: (target, owner) =>
    target?.owner?.label === owner?.label || visibility.instanceIsInPlayerSight(target, owner),
  updateInstanceVisibility: instance => instance.context?.map?.refreshVision?.(),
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
const { UnitTargeting } = load(app('classes/unit/UnitTargeting.ts'), unitMocks)
const { VisionGrid } = load(app('services/VisionGrid.ts'))
const { AnimalCombat } = load(app('classes/animal/AnimalCombat.ts'), unitMocks)
const { ACTION_TYPES: A, WORK_TYPES: W, UNIT_TYPES: U, FAMILY_TYPES: F } = constants

// Rendering and clocks are replaced; action conditions, commands, transitions,
// spatial searches and A* all use the production implementations.
function world() {
  const entities = new Map()
  const units = []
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
    getIndexedChildByLabel: label => entities.get(label) ?? null,
  }
  const owner = {
    label: 'player',
    isPlayed: true,
    buildings: [],
    food: 0,
    config: {
      buildings: {
        Granary: { accept: ['wheat', 'berry'] },
        StoragePit: { accept: ['meat', 'wood', 'gold', 'stone', 'fish'] },
      },
    },
    isEnemy: other => other?.label === 'enemy',
    views: new VisionGrid(19),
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
    entities.set(value.label, value)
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
    const components = [
      new UnitMovement(value),
      new UnitCommands(value),
      new UnitActions(value),
      new UnitCombat(value),
      new UnitTargeting(value),
    ]
    for (const component of components) {
      for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(component))) {
        if (name !== 'constructor') value[name] = component[name].bind(component)
      }
    }
    value.unitCombat = components[3]
    value.getActionCondition = (target, action = value.action) => combat.getActionCondition(value, target, action)
    value.setDest = target => {
      if (!value.searchingTarget && value.targetMemory?.label !== target.label) value.clearTargetMemory()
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
      value.clearTargetMemory()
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
    units.push(value)
    map.refreshVision?.()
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
  function enableFog() {
    map.revealEverything = false
    map.refreshVision = () => {
      owner.views.visibleBy.clear()
      owner.views.visibleCount.fill(0)
      for (const viewer of units) {
        for (let i = 0; i < 20; i++)
          for (let j = 0; j < 20; j++) {
            if (!viewer.isDead && Math.hypot(viewer.i - i, viewer.j - j) <= viewer.sight) {
              owner.views.addViewer(i, j, viewer)
              owner.views.setViewed(i, j)
            }
          }
      }
      for (const target of entities.values()) owner.views.observeTarget(target)
    }
    map.refreshVision()
  }
  function moveTarget(target, i, j) {
    const old = map.grid[target.i][target.j]
    if (old.has === target) {
      old.has = null
      old.solid = false
    }
    for (const row of map.instanceBuckets)
      for (const bucket of row) {
        const index = bucket.indexOf(target)
        if (index >= 0) bucket.splice(index, 1)
      }
    const cell = map.grid[i][j]
    Object.assign(target, { i, j, x: cell.x, y: cell.y })
    cell.has = target
    cell.solid = true
    map.instanceBuckets[Math.floor(i / 8)][Math.floor(j / 8)].push(target)
    map.refreshVision?.()
  }
  function removeTarget(target) {
    target.isDead = true
    target.isDestroyed = true
    target.quantity = 0
    owner.views.observeTarget(target, map.revealEverything)
    entities.delete(target.label)
    const cell = map.grid[target.i][target.j]
    if (cell.has === target) {
      cell.has = null
      cell.solid = false
    }
    for (const row of map.instanceBuckets)
      for (const bucket of row) {
        const index = bucket.indexOf(target)
        if (index >= 0) bucket.splice(index, 1)
      }
  }
  return { map, owner, entity, unit, step, arrive, enableFog, moveTarget, removeTarget }
}

module.exports = { world, constants, lib, unitMocks, load, app, A, W, U, F }
