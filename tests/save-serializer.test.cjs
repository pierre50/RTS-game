const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const babel = require('@babel/core')

function loadSaveSerializer() {
  const filename = path.join(__dirname, '../app/serialization/SaveSerializer.ts')
  const source = fs.readFileSync(filename, 'utf8')
  const { code } = babel.transformSync(source, {
    filename,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }], '@babel/preset-typescript'],
  })
  const module = { exports: {} }
  const mockRequire = id => {
    if (id === '../lib') {
      return {
        filterObject(sourceObject, keys) {
          return keys.reduce((result, key) => {
            if (sourceObject[key] !== undefined) result[key] = sourceObject[key]
            return result
          }, {})
        },
        getGaiaAnimals: gaia => gaia?.animals ?? gaia?.units ?? [],
      }
    }
    return require(id)
  }
  new Function('module', 'exports', 'require', code)(module, module.exports, mockRequire)
  return module.exports
}

function loadRestoreAIState() {
  const filename = path.join(__dirname, '../app/classes/map/MapSaveRestore.ts')
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }], '@babel/preset-typescript'],
  })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', code)(module, module.exports, request => {
    if (request === '../../constants')
      return { FAMILY_TYPES: { unit: 'unit', building: 'building' }, PLAYER_TYPES: { ai: 'AI' } }
    if (request === '../../lib') return { boardTransport: () => {} }
    return require(request)
  })
  return module.exports.restoreAIState
}

function makeContext(mapOverrides = {}) {
  return {
    scheduler: { elapsedMs: 123 },
    controls: { camera: { x: 10, y: 20 } },
    players: [
      {
        label: 'player-1',
        type: 'Human',
        isPlayed: true,
        buildings: [],
        units: [],
        corpses: [],
        views: { toJSON: () => [[{}]] },
      },
    ],
    map: {
      seed: 42,
      size: 144,
      mapType: 'plain',
      positionsCount: 2,
      pregeneratedBlueprintId: null,
      resources: new Set(),
      gaia: { units: [] },
      grid: [[{ type: 'Grass', z: 0, fogSprites: [] }]],
      ...mapOverrides,
    },
  }
}

const { serializeGame } = loadSaveSerializer()

test('AI command state and assault membership pass through the save and restore boundary', () => {
  const context = makeContext()
  const command = { savedAt: 123, state: { reason: 'Defending', operation: { target: 'enemy-base' } } }
  Object.assign(context.players[0], { type: 'AI', commander: { snapshot: () => command } })
  context.players[0].units.push({ type: 'Clubman', label: 'soldier', i: 1, j: 1, assault: true })
  const saved = serializeGame(context)
  assert.deepEqual(saved.players[0].aiState.command, command)
  assert.equal(saved.players[0].units[0].assault, true)
  let restored
  loadRestoreAIState()(
    {
      type: 'AI',
      getNow: () => 123,
      enemyUnitMemory: new Map(),
      enemyBuildingMemory: new Map(),
      threatenedTargets: new Map(),
      commander: {
        restore: value => {
          restored = value
        },
      },
    },
    saved.players[0],
    {}
  )
  assert.deepEqual(restored, command)
})

test('unit saves retain independent observations instead of hidden live target coordinates', () => {
  const context = makeContext()
  const memory = {
    label: 'gazelle',
    family: 'animal',
    type: 'Gazelle',
    action: 'hunt',
    i: 3,
    j: 4,
    x: -32,
    y: 112,
    size: 1,
  }
  context.players[0].units.push({
    type: 'Villager',
    i: 1,
    j: 1,
    dest: { label: 'gazelle', i: 40, j: 40 },
    previousDest: { label: 'gold', i: 5, j: 6 },
    targetMemory: memory,
    previousTargetMemory: {
      ...memory,
      label: 'gold',
      family: 'resource',
      type: 'Gold',
      action: 'minegold',
      i: 5,
      j: 6,
    },
  })
  const unit = serializeGame(context).players[0].units[0]
  assert.deepEqual(unit.dest, [3, 4, 'gazelle'])
  assert.deepEqual(unit.previousDest, [5, 6, 'gold'])
  assert.deepEqual(unit.targetMemory, memory)
  memory.i = 12
  assert.equal(unit.targetMemory.i, 3)
  assert.notEqual(unit.previousTargetMemory, context.players[0].units[0].previousTargetMemory)
})

test('animal saves preserve the ambient walk deadline and reaction phase', () => {
  const context = makeContext({
    gaia: { units: [{ type: 'Gazelle', i: 0, j: 0, ambientWalkAt: 5125, ambientCheckOriginMs: 125 }] },
  })
  const save = serializeGame(context)
  assert.equal(save.animals[0].ambientWalkAt, 5125)
  assert.equal(save.animals[0].ambientCheckOriginMs, 125)
})

test('animal timer validation accepts older saves and rejects invalid deadlines', () => {
  const load = require('./helpers/load-ts.cjs')
  const { validateSaveData } = load(path.join(__dirname, '../app/serialization/SaveValidator.ts'), {
    '../constants': { ACTION_TYPES: {}, SHEET_TYPES: {}, PLAYER_TYPES: { human: 'Human', ai: 'AI' } },
    'pixi.js': { Assets: { cache: { get: () => ({ animals: { Gazelle: {} } }) } } },
  })
  const animal = { type: 'Gazelle', i: 1, j: 1 }
  const save = {
    world: { seed: 1, size: 2, mapType: 'plain' },
    camera: { x: 0, y: 0 },
    resources: [],
    animals: [animal],
    players: [
      { type: 'Human', isPlayed: true, views: Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => ({}))) },
    ],
  }
  assert.doesNotThrow(() => validateSaveData(save))
  for (const key of ['ambientWalkAt', 'ambientCheckOriginMs']) {
    animal[key] = 125
    assert.doesNotThrow(() => validateSaveData(save))
    for (const value of [-1, Infinity, NaN, '5000']) {
      animal[key] = value
      assert.throws(() => validateSaveData(save), /Invalid save file/)
    }
    delete animal[key]
  }
})

test('seeded saves omit the full map grid', () => {
  const save = serializeGame(makeContext())

  assert.equal(save.version, 2)
  assert.equal(save.world.seed, 42)
  assert.equal(save.world.size, 144)
  assert.equal(save.world.mapType, 'plain')
  assert.equal(Object.hasOwn(save, 'map'), false)
})

test('saves without a seed do not write a legacy map fallback', () => {
  const save = serializeGame(makeContext({ seed: null }))

  assert.equal(save.version, 2)
  assert.equal(Object.hasOwn(save, 'map'), false)
})

test('AI saves preserve the last seen enemy position and health', () => {
  const context = makeContext()
  Object.assign(context.players[0], {
    type: 'AI',
    getNow: () => 1000,
    enemyUnitMemory: new Map([
      ['enemy', { instance: { label: 'enemy' }, i: 3, j: 4, hitPoints: 12, totalHitPoints: 20, lastSeenAt: 900 }],
    ]),
    enemyBuildingMemory: new Map(),
    threatenedTargets: new Map(),
    navalOperation: {
      stage: 'sailing',
      startedAt: 850,
      transportLabel: 'boat',
      targetLabel: 'enemy',
      unitLabels: ['soldier'],
      landingCell: { i: 8, j: 9 },
      loadShoreCell: { i: 1, j: 2 },
      loadCoastCell: { i: 1, j: 3 },
    },
  })

  const save = serializeGame(context)

  assert.deepEqual(save.players[0].aiState.enemyUnits[0], {
    instance: 'enemy',
    lastSeenAgo: 100,
    i: 3,
    j: 4,
    hitPoints: 12,
    totalHitPoints: 20,
  })
  assert.equal(save.players[0].aiState.navalOperation.startedAgo, 150)
  assert.deepEqual(save.players[0].aiState.navalOperation.landingCell, { i: 8, j: 9 })
})

test('AI load restores the last seen position instead of the hidden live position', () => {
  const restoreAIState = loadRestoreAIState()
  const enemy = { label: 'enemy', family: 'unit', i: 40, j: 40, hitPoints: 20, totalHitPoints: 20, owner: {} }
  const player = {
    type: 'AI',
    getNow: () => 1000,
    isEnemy: () => true,
    views: { isVisible: () => false },
    enemyUnitMemory: new Map(),
    enemyBuildingMemory: new Map(),
    threatenedTargets: new Map(),
    rememberEnemy(instance) {
      this.enemyUnitMemory.set(instance.label, {
        instance,
        label: instance.label,
        i: instance.i,
        j: instance.j,
        hitPoints: instance.hitPoints,
        totalHitPoints: instance.totalHitPoints,
      })
    },
  }
  const savedPlayer = {
    aiState: {
      enemyUnits: [{ instance: 'enemy', i: 3, j: 4, hitPoints: 12, totalHitPoints: 20, lastSeenAgo: 100 }],
      navalOperation: { stage: 'sailing', startedAgo: 150, transportLabel: 'boat', targetLabel: 'enemy' },
    },
  }

  restoreAIState(player, savedPlayer, { getChildByLabel: () => enemy })

  const memory = player.enemyUnitMemory.get('enemy')
  assert.equal(memory.i, 3)
  assert.equal(memory.j, 4)
  assert.equal(memory.hitPoints, 12)
  assert.equal(memory.lastSeenAt, 900)
  assert.equal(player.navalOperation.startedAt, 850)
  assert.equal(player.navalOperation.stage, 'sailing')

  let indexedLookups = 0
  restoreAIState(player, savedPlayer, {
    getIndexedChildByLabel: label => {
      indexedLookups++
      return label === enemy.label ? enemy : null
    },
    getChildByLabel: () => {
      throw new Error('restore bypassed the label index')
    },
  })
  assert.ok(indexedLookups > 0)
  assert.deepEqual(player.enemyUnitMemory.get('enemy'), memory)
})
