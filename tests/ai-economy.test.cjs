const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const babel = require('@babel/core')

function loadAIEconomy(libOverrides = {}) {
  const filename = path.join(__dirname, '../app/ai/AIEconomy.ts')
  const source = fs.readFileSync(filename, 'utf8')
  const { code } = babel.transformSync(source, {
    filename,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }], '@babel/preset-typescript'],
  })
  const constants = {
    ACTION_TYPES: {
      attack: 'attack',
      build: 'build',
      delivery: 'delivery',
      fishing: 'fishing',
      hunt: 'hunt',
      takemeat: 'takemeat',
    },
    BUILDING_TYPES: {
      academy: 'Academy',
      archeryRange: 'ArcheryRange',
      barracks: 'Barracks',
      granary: 'Granary',
      stable: 'Stable',
      storagePit: 'StoragePit',
      townCenter: 'TownCenter',
    },
    FAMILY_TYPES: { building: 'building' },
    UNIT_TYPES: { scout: 'Scout', villager: 'Villager' },
    WORK_TYPES: {
      builder: 'builder',
      farmer: 'farmer',
      fisher: 'fisher',
      forager: 'forager',
      goldminer: 'goldminer',
      hunter: 'hunter',
      stoneminer: 'stoneminer',
      woodcutter: 'woodcutter',
    },
  }
  const module = { exports: {} }
  const localRequire = request => {
    if (request === '../constants') return constants
    if (request === '../lib') {
      return {
        getCellsAroundPoint: (x, y, grid, distance, condition = () => true) => {
          const cells = []
          for (let i = x - distance; i <= x + distance; i++) {
            for (let j = y - distance; j <= y + distance; j++) {
              if (i === x && j === y) continue
              const cell = grid[i]?.[j]
              if (cell && condition(cell)) cells.push(cell)
            }
          }
          return cells
        },
        getClosestInstance: (_source, targets) => [...targets][0] || false,
        getGaiaAnimals: gaia => gaia?.animals ?? gaia?.units ?? [],
        getInstancePath: (unit, i, j) => (unit.reachableCells?.has(`${i}:${j}`) ? [{ i, j }] : []),
        instancesDistance: () => 100,
        ...libOverrides,
      }
    }
    if (/\/(frameCache|SpatialIndex|Traversal|RevisionSet)$/.test(request))
      return require('./helpers/load-ts.cjs')(path.resolve(path.dirname(filename), request + '.ts'))
    return require(request)
  }
  new Function('module', 'exports', 'require', code)(module, module.exports, localRequire)
  return { AIEconomy: module.exports.AIEconomy, constants }
}

test('resource safety uses the last known enemy position, not its hidden live position', () => {
  const { AIEconomy } = loadAIEconomy({
    instancesDistance: (a, b) => Math.abs(a.i - b.i) + Math.abs(a.j - b.j),
  })
  const hiddenEnemy = { i: 40, j: 40 }
  const memory = { i: 2, j: 2, instance: hiddenEnemy, visible: false }
  const economy = new AIEconomy({ getEnemyMemories: () => [memory] })

  assert.equal(economy.isLocationSafe({ i: 3, j: 3 }), false)
  assert.equal(economy.isLocationSafe({ i: 40, j: 40 }), true)
})

test('moves excess live hunters to berries when hunting occupies every food slot', () => {
  const { AIEconomy, constants } = loadAIEconomy()
  const berry = { i: 2, j: 2, quantity: 100 }
  const animal = { i: 6, j: 6, hitPoints: 8, totalHitPoints: 8, isDead: false, type: 'Gazelle' }
  const assignments = []
  const ai = {
    buildingsByTypes: () => [],
    foundedAnimals: new Set([animal]),
    foundedBerrybushs: new Set([berry]),
    foundedDeadAnimals: new Set(),
    foundedEnemyBuildings: new Set(),
    foundedEnemyUnits: new Set(),
    foundedFish: new Set(),
    getHomeAnchor: () => null,
  }
  const hunters = Array.from({ length: 4 }, (_, index) => {
    const villager = {
      action: constants.ACTION_TYPES.hunt,
      dest: animal,
      hitPoints: 20,
      i: index,
      inactif: false,
      j: index,
      work: constants.WORK_TYPES.hunter,
      sendToBerrybush: target => assignments.push([index, target]),
      stop: () => {
        villager.action = null
        villager.dest = null
        villager.inactif = true
      },
    }
    return villager
  })
  const economy = new AIEconomy(ai)

  economy.assignFoodSources(
    [],
    {
      villagersForaging: [],
      villagersFarming: [],
      villagersFishing: [],
      villagersHunting: hunters,
      villagersOnFood: hunters,
    },
    { maxVillagersOnFood: 4 },
    []
  )

  assert.ok(hunters.some(villager => villager.inactif))
  assert.ok(assignments.length > 0)
})

test('worker snapshots always expose farmer and fisher collections', () => {
  const { AIEconomy } = loadAIEconomy()
  const snapshot = new AIEconomy({}).getWorkerSnapshot([])

  assert.deepEqual(snapshot.villagersFarming, [])
  assert.deepEqual(snapshot.villagersFishing, [])
})

test('food scoring prefers a nearby full farm over distant depleted berries', () => {
  const { AIEconomy } = loadAIEconomy()
  const drop = { i: 0, j: 0 }
  const economy = new AIEconomy({ config: {} })
  const targets = economy.getFoodWorkerTargets(
    1,
    {
      animals: [],
      berries: [{ i: 25, j: 25, quantity: 10 }],
      carcasses: [],
      farms: [{ i: 2, j: 2, quantity: 250 }],
      fish: [],
      meatDrops: [drop],
      plantDrops: [drop],
    },
    {}
  )

  assert.deepEqual(targets, { berry: 0, carcass: 0, farm: 1, fish: 0, hunt: 0 })
})

test('food scoring prefers a nearby carcass over a distant farm', () => {
  const { AIEconomy } = loadAIEconomy()
  const drop = { i: 0, j: 0 }
  const economy = new AIEconomy({ config: {} })
  const targets = economy.getFoodWorkerTargets(
    1,
    {
      animals: [],
      berries: [],
      carcasses: [{ i: 1, j: 1, quantity: 150 }],
      farms: [{ i: 25, j: 25, quantity: 250 }],
      fish: [],
      meatDrops: [drop],
      plantDrops: [drop],
    },
    {}
  )

  assert.deepEqual(targets, { berry: 0, carcass: 1, farm: 0, fish: 0, hunt: 0 })
})

function createGrid(size, waterCells = []) {
  const water = new Set(waterCells.map(([i, j]) => `${i}:${j}`))
  return Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => ({
      border: false,
      category: water.has(`${i}:${j}`) ? 'Water' : 'Grass',
      i,
      inclined: false,
      j,
      solid: false,
    }))
  )
}

function fishingCacheScenario({ cached = true, blockAfterOrder = false, twoFish = false, throwOnOrder = false } = {}) {
  let pathCalls = 0,
    blocked = false
  const { AIEconomy } = loadAIEconomy({
    getInstancePath: (unit, i, j) => {
      pathCalls++
      if (blocked || (unit.label === 'first' && i >= 6)) return []
      return [{ i, j }]
    },
  })
  const fish = [{ label: 'near', i: 3, j: 3, quantity: 250 }]
  if (twoFish) fish.push({ label: 'far', i: 7, j: 7, quantity: 250 })
  const orders = []
  const available = ['first', 'second'].slice(0, twoFish ? 2 : 1).map(label => ({
    label,
    i: 0,
    j: 0,
    inactif: true,
    sendToFish: target => {
      orders.push([label, target.label])
      if (blockAfterOrder) blocked = true
      if (throwOnOrder) throw new Error('test command failure')
    },
  }))
  const ai = {
    buildingsByTypes: () => [],
    config: {},
    context: {
      map: {
        grid: createGrid(
          10,
          fish.map(f => [f.i, f.j])
        ),
      },
    },
    foundedAnimals: new Set(),
    foundedBerrybushs: new Set(),
    foundedDeadAnimals: new Set(),
    foundedFish: new Set(fish),
    getHomeAnchor: () => null,
  }
  const economy = new AIEconomy(ai)
  economy.getFoodWorkerTargets = () => ({ berry: 0, carcass: 0, farm: 0, fish: available.length, hunt: 0 })
  if (!cached) {
    const original = economy.getReachableFishShoreCell.bind(economy)
    economy.getReachableFishShoreCell = (...args) => {
      economy.fishShoreCache?.clear()
      return original(...args)
    }
  }
  return {
    economy,
    available,
    fish,
    orders,
    count: () => pathCalls,
    run: () => economy.assignFoodSources(available, {}, { maxVillagersOnFood: 2 }, []),
  }
}

test('fishing planning reuses shore paths without changing its chosen target', () => {
  const before = fishingCacheScenario({ cached: false }),
    after = fishingCacheScenario()
  assert.equal(after.run(), before.run())
  assert.deepEqual(after.orders, before.orders)
  assert.equal(after.count() * 2, before.count(), 'the census and first assignment should share their paths')
  const count = after.count()
  after.economy.getReachableFishShoreCell(after.fish[0], { i: 0, j: 0 })
  assert.ok(after.count() > count, 'results must not survive the assignment pass')
})

test('fishing clears previously planned paths before orders can change obstacles', () => {
  const before = fishingCacheScenario({ cached: false, blockAfterOrder: true, twoFish: true })
  const after = fishingCacheScenario({ blockAfterOrder: true, twoFish: true })
  assert.equal(after.run(), before.run())
  assert.deepEqual(after.orders, [['first', 'near']])
  assert.deepEqual(after.orders, before.orders)
  assert.equal(after.available.length, before.available.length)
})

test('fishing cache is discarded when a command throws', () => {
  const scenario = fishingCacheScenario({ throwOnOrder: true })
  assert.throws(scenario.run, /test command failure/)
  const count = scenario.count()
  scenario.economy.getReachableFishShoreCell(scenario.fish[0], { i: 0, j: 0 })
  assert.ok(scenario.count() > count)
  assert.equal(scenario.economy.fishShoreCache, undefined)
})

test('villager economy rejects fish with no reachable shore cell', () => {
  const { AIEconomy } = loadAIEconomy()
  const assignments = []
  const villager = {
    hitPoints: 20,
    i: 0,
    inactif: true,
    j: 0,
    reachableCells: new Set(),
    sendToFish: target => assignments.push(target),
  }
  const ai = {
    buildingsByTypes: () => [],
    config: {},
    context: {
      map: {
        grid: createGrid(5, [
          [1, 1],
          [1, 2],
          [1, 3],
          [2, 1],
          [2, 2],
          [2, 3],
          [3, 1],
          [3, 2],
          [3, 3],
        ]),
      },
    },
    foundedAnimals: new Set(),
    foundedBerrybushs: new Set(),
    foundedDeadAnimals: new Set(),
    foundedEnemyBuildings: new Set(),
    foundedEnemyUnits: new Set(),
    foundedFish: new Set([{ i: 2, j: 2, quantity: 250 }]),
    getHomeAnchor: () => null,
  }
  const economy = new AIEconomy(ai)

  const actions = economy.assignFoodSources(
    [villager],
    {
      villagersForaging: [],
      villagersFarming: [],
      villagersFishing: [],
      villagersHunting: [],
      villagersOnFood: [],
    },
    { maxVillagersOnFood: 1 },
    []
  )

  assert.equal(actions, 0)
  assert.deepEqual(assignments, [])
})

test('villager economy assigns reachable shore fish with the validated shore cell', () => {
  const { AIEconomy } = loadAIEconomy()
  const assignments = []
  const fish = { i: 2, j: 2, quantity: 250 }
  const villager = {
    hitPoints: 20,
    i: 0,
    inactif: true,
    j: 0,
    reachableCells: new Set(['1:2']),
    sendToFish: target => assignments.push(target),
  }
  const ai = {
    buildingsByTypes: () => [],
    config: {},
    context: {
      map: {
        grid: createGrid(5, [[2, 2]]),
      },
    },
    foundedAnimals: new Set(),
    foundedBerrybushs: new Set(),
    foundedDeadAnimals: new Set(),
    foundedEnemyBuildings: new Set(),
    foundedEnemyUnits: new Set(),
    foundedFish: new Set([fish]),
    getHomeAnchor: () => null,
  }
  const economy = new AIEconomy(ai)

  const actions = economy.assignFoodSources(
    [villager],
    {
      villagersForaging: [],
      villagersFarming: [],
      villagersFishing: [],
      villagersHunting: [],
      villagersOnFood: [],
    },
    { maxVillagersOnFood: 1 },
    []
  )

  assert.equal(actions, 1)
  assert.equal(assignments[0], fish)
})
