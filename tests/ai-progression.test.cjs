const assert = require('node:assert/strict')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const constants = load('./app/constants/entities.ts')
const buildings = require('../public/assets/data/gameplay/buildings.json')
const units = require('../public/assets/data/gameplay/units.json')
const technologies = require('../public/assets/data/technologies/technologies.json')
const canAfford = (owner, cost = {}) => Object.entries(cost).every(([key, amount]) => owner[key] >= amount)
const pay = (owner, cost = {}) =>
  Object.entries(cost).forEach(([key, amount]) => {
    owner[key] -= amount
  })
const mocks = {
  '../constants': constants,
  '../lib': {
    canAfford,
    getPositionInGridAroundInstance: anchor => ({ i: anchor.i + 5, j: anchor.j + 5 }),
    instancesDistance: (a, b) => Math.abs(a.i - b.i) + Math.abs(a.j - b.j),
  },
}
const { AIStrategy } = load('./app/ai/AIStrategy.ts', mocks)
const { AIEconomy } = load('./app/ai/AIEconomy.ts', mocks)

function world({ age = 0, workers = 3, difficulty = 'medium', stone = 50 } = {}) {
  const orders = []
  const ai = {
    age,
    food: 150,
    wood: 100,
    gold: 0,
    stone,
    population: workers,
    populationMax: 12,
    phase: 'economy',
    technologies: [],
    techs: structuredClone(technologies),
    config: { buildings, units },
    buildings: [],
    units: [],
    foundedGolds: new Set([{}]),
    foundedStones: new Set([{}]),
    foundedFish: new Set(),
    foundedAnimals: new Set(),
    foundedDeadAnimals: new Set(),
    foundedBerrybushs: new Set([{ i: 0, j: 0, quantity: 1000 }]),
    commander: { state: { level: 'calm' } },
    getLivingUnitsByType(type) {
      return this.units.filter(unit => unit.type === type && !unit.isDead)
    },
    buildingsByTypes(types) {
      return this.buildings.filter(building => types.includes(building.type) && !building.isDead)
    },
    getHomeAnchor() {
      return this.buildings[0]
    },
    hasNotReachBuildingLimit(type, list = []) {
      return !this.maxBuildingByAge[this.age][type] || list.length < this.maxBuildingByAge[this.age][type]
    },
    buyBuilding(i, j, type) {
      orders.push(['attemptBuilding', type])
      if (!eligible(buildings[type]) || !canAfford(this, buildings[type].cost)) return false
      pay(this, buildings[type].cost)
      addBuilding(type, false)
      return true
    },
  }
  function eligible(config) {
    return (config.conditions || []).every(condition => {
      if (condition.key === 'hasBuilt') return ai.buildings.some(b => b.type === condition.value && b.isBuilt)
      const value = ai[condition.key]
      if (condition.op === '>=') return value >= condition.value
      if (condition.op === '>') return value > condition.value
      if (condition.op === '=') return value === condition.value
      if (condition.op === 'includes') return value.includes(condition.value)
      throw new Error(`Unsupported condition ${condition.op}`)
    })
  }
  function addUnit(type) {
    const unit = { type, hitPoints: 100, work: 'forager', inactif: false }
    ai.units.push(unit)
    ai.population = ai.units.length
    return unit
  }
  for (let i = 0; i < workers; i++) addUnit('Villager')
  function addBuilding(type, isBuilt = true) {
    const building = {
      type,
      i: 0,
      j: 0,
      isBuilt,
      loading: null,
      queue: [],
      technology: null,
      remaining: isBuilt ? 0 : buildings[type].constructionTime,
      buyUnit(unitType) {
        if (
          !this.isBuilt ||
          this.queue.length ||
          this.loading !== null ||
          ai.population >= ai.populationMax ||
          !canAfford(ai, units[unitType].cost)
        )
          return false
        pay(ai, units[unitType].cost)
        this.queue.push(unitType)
        this.loading = 0
        this.remaining = units[unitType].trainingTime || 25
        orders.push(['unit', unitType])
        return true
      },
      buyTechnology(type) {
        if (!this.isBuilt || this.queue.length || this.loading !== null || !canAfford(ai, ai.techs[type].cost))
          return false
        assert.ok(buildings[this.type].technologies.includes(type), `${this.type} cannot research ${type}`)
        assert.ok(eligible(ai.techs[type]), `${type} prerequisites`)
        pay(ai, ai.techs[type].cost)
        this.technology = { type }
        this.loading = 0
        this.remaining = ai.techs[type].researchTime
        orders.push(['research', type])
        return true
      },
    }
    ai.buildings.push(building)
    return building
  }
  addBuilding('TownCenter')
  const strategy = new AIStrategy(ai, difficulty)
  ai.strategy = strategy
  strategy.applyConfig(ai)
  strategy.getNavalOpportunity = () => ({})
  strategy.shouldBuildDock = () => false
  strategy.handleNavalActions = () => 0
  const economy = new AIEconomy(ai)
  function snapshot() {
    const list = type => ai.buildingsByTypes([type])
    const infantry = ai.units.filter(unit => unit.type !== 'Villager')
    return {
      map: { grid: [] },
      knownEnemyPositions: [],
      villagers: ai.getLivingUnitsByType('Villager'),
      maxVillagers: Math.floor(strategy.maxVillagerPerAge[ai.age] * strategy.difficultyConfig.popCapMultiplier),
      towncenters: list('TownCenter'),
      houses: list('House'),
      farms: list('Farm'),
      granarys: list('Granary'),
      storagepits: list('StoragePit'),
      markets: list('Market'),
      governmentCenters: list('GovernmentCenter'),
      barracks: list('Barracks'),
      archeryRanges: list('ArcheryRange'),
      stables: list('Stable'),
      academies: list('Academy'),
      watchTowers: list('WatchTower'),
      sentryTowers: [],
      notBuiltHouses: list('House').filter(b => !b.isBuilt),
      infantry,
      maxInfantry: ai.maxInfantryByAge[ai.age],
      infantryUnit: strategy.getBestInfantryUnit(),
      archers: [],
      maxArcher: 0,
      archerUnit: strategy.getBestArcherUnit(),
      cavalry: [],
      maxCavalry: 0,
      hoplites: [],
      maxHoplite: 0,
    }
  }
  function tick() {
    const targets = economy.getResourceTargets(ai.getLivingUnitsByType('Villager').length)
    for (const [resource, count] of [
      ['food', targets.maxVillagersOnFood],
      ['wood', targets.maxVillagersOnWood],
      ['gold', targets.maxVillagersOnGold],
      ['stone', targets.maxVillagersOnStone],
    ])
      ai[resource] += count * 2
    for (const b of [...ai.buildings]) {
      if (b.remaining <= 0) continue
      b.remaining -= 5
      if (b.remaining > 0) continue
      if (!b.isBuilt) {
        b.isBuilt = true
        ai.populationMax += buildings[b.type].increasePopulation || 0
      } else if (b.technology) {
        const type = b.technology.type
        if (ai.techs[type].key === 'age') ai.age = ai.techs[type].value
        else ai.technologies.push(type)
        b.technology = null
        b.loading = null
      } else if (b.queue.length) {
        addUnit(b.queue.shift())
        b.loading = null
      }
    }
    const state = snapshot()
    strategy.updatePhase(state.villagers.length, state.infantry.length, state.infantry.length * 3)
    strategy.handleDevelopmentActions(state)
    for (const key of ['food', 'wood', 'gold', 'stone']) assert.ok(ai[key] >= 0, `${key} went negative`)
  }
  return { ai, strategy, economy, snapshot, addBuilding, addUnit, orders, tick }
}

for (const difficulty of ['easy', 'medium', 'hard']) {
  test(`${difficulty}: low starting resources fund every age, towers and advanced economic technologies`, () => {
    const w = world({ difficulty })
    const expectedTechs = [
      'ResearchWatchTower',
      'ResearchSentryTower',
      'ResearchGuardTower',
      'ResearchBallistaTower',
      'Irrigation',
      'Craftsmanship',
      'Coinage',
    ]
    for (let i = 0; i < 1200 && !expectedTechs.every(tech => w.ai.technologies.includes(tech)); i++) w.tick()
    assert.equal(w.ai.age, 3)
    for (const type of ['ToolAge', 'BronzeAge', 'IronAge'])
      assert.equal(w.orders.filter(([kind, name]) => kind === 'research' && name === type).length, 1, type)
    for (const tech of expectedTechs) assert.ok(w.ai.technologies.includes(tech), tech)
    assert.equal(w.ai.buildingsByTypes(['WatchTower']).filter(b => b.isBuilt).length, 3)
    assert.equal(
      w.orders.some(([kind, type]) => kind === 'attemptBuilding' && type === 'SentryTower'),
      false
    )
  })
}

test('an idle town center starts the affordable age before another villager', () => {
  const w = world({ workers: 12 })
  w.ai.food = 600
  w.ai.populationMax = 30
  w.strategy.handleDevelopmentActions(w.snapshot())
  assert.equal(w.ai.buildings[0].technology.type, 'ToolAge')
  assert.equal(
    w.orders.some(([kind]) => kind === 'unit'),
    false
  )
  assert.deepEqual(w.strategy.getAgeUpReserve(), {})
})

test('age savings use actual villagers and configured costs, survive reinforcement, and release in emergencies', () => {
  const w = world({ age: 2, workers: 31 })
  for (let i = 0; i < 20; i++) w.addUnit('Clubman')
  assert.deepEqual(w.strategy.getAgeUpReserve(), {})
  w.addUnit('Villager')
  w.ai.techs.IronAge.cost.gold = 925
  w.ai.commander.state.level = 'reinforce'
  assert.deepEqual(w.strategy.getAgeUpReserve(), { food: 1050, gold: 925 })
  w.ai.food = 1000
  assert.equal(w.strategy.canSpendWithReserve({ food: 50 }, w.strategy.getAgeUpReserve()), false)
  w.ai.commander.state.level = 'emergency'
  assert.deepEqual(w.strategy.getSpendingReserve(), {})
  w.ai.food = 2000
  w.ai.gold = 2000
  w.strategy.handleTechnologyActions(w.snapshot())
  assert.equal(w.ai.buildings[0].technology, null)
})

test('tower deficits trigger stone prospecting at tool age and stop mining when funded', () => {
  const w = world({ age: 1, workers: 8, stone: 50 })
  w.ai.foundedStones.clear()
  assert.equal(w.strategy.getEconomicDemand().stone, 250)
  assert.ok(w.economy.getResourceTargets(8).maxVillagersOnStone >= 1)
  w.ai.stone = 300
  assert.equal(w.economy.getResourceTargets(8).maxVillagersOnStone, 0)
  w.ai.stone = 0
  w.addBuilding('WatchTower', false)
  w.addBuilding('WatchTower', false)
  assert.equal(w.strategy.getEconomicDemand().stone, 0)
  assert.equal(w.economy.getResourceTargets(8).maxVillagersOnStone, 0)
})

test('missing granary and storage are built without distant berry trips; market waits for the granary', () => {
  const w = world({ age: 1, workers: 8 })
  w.ai.wood = 500
  w.strategy.handleBuildingActions(w.snapshot())
  assert.equal(w.ai.buildingsByTypes(['Granary']).length, 1)
  assert.equal(w.ai.buildingsByTypes(['StoragePit']).length, 1)
  assert.equal(w.ai.buildingsByTypes(['Market']).length, 0)
  w.ai.buildingsByTypes(['Granary'])[0].isBuilt = true
  w.strategy.handleBuildingActions(w.snapshot())
  assert.equal(w.ai.buildingsByTypes(['Market']).length, 1)
})

test('a busy barracks keeps the research budget and starts research once its soldier finishes', () => {
  const w = world({ age: 1, workers: 8 })
  const barracks = w.addBuilding('Barracks')
  w.ai.food = 100
  barracks.queue.push('Clubman')
  barracks.loading = 0
  w.strategy.handleDevelopmentActions(w.snapshot())
  assert.equal(w.ai.food, 100)
  barracks.queue.length = 0
  barracks.loading = null
  w.ai.food = 150
  w.strategy.handleDevelopmentActions(w.snapshot())
  assert.equal(barracks.technology.type, 'BattleAxe')
  assert.equal(barracks.queue.length, 0)
  assert.ok(w.orders.some(([kind, type]) => kind === 'unit' && type === 'Villager'))
  assert.equal(
    w.orders.some(([kind, type]) => kind === 'unit' && type === 'Axeman'),
    false
  )
})

test('technology savings do not prevent an urgently needed farm', () => {
  const w = world({ age: 1, workers: 8 })
  w.addBuilding('Granary')
  w.addBuilding('Market')
  w.ai.technologies.push('ResearchWatchTower')
  w.ai.food = 0
  w.ai.wood = buildings.Farm.cost.wood
  w.strategy.shouldBuyFarm = () => true
  w.strategy.handleBuildingActions(w.snapshot())
  assert.equal(w.ai.buildingsByTypes(['Farm']).length, 1)
})
