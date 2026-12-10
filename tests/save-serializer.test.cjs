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
