const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')

const constants = {
  ACTION_TYPES: {},
  BUILDING_TYPES: {},
  FAMILY_TYPES: { unit: 'unit', building: 'building' },
  UNIT_TYPES: { villager: 'Villager', scout: 'Scout' },
  WORK_TYPES: { forager: 'forager', hunter: 'hunter', fisher: 'fisher', farmer: 'farmer' },
}
const mocks = {
  '../constants': constants,
  '../lib': {},
  './config': { BASE_TARGET_VALUE_BY_TYPE: { TownCenter: 12, Villager: 8 } },
}
const { AIMilitary } = load(path.join(__dirname, '../app/ai/AIMilitary.ts'), mocks)
const { AIEconomy } = load(path.join(__dirname, '../app/ai/AIEconomy.ts'), mocks)
const { ReferenceMilitary, ReferenceEconomy } = load(path.join(__dirname, 'fixtures/ai-scoring-reference.ts'), mocks)
Object.setPrototypeOf(ReferenceMilitary.prototype, AIMilitary.prototype)
Object.setPrototypeOf(ReferenceEconomy.prototype, AIEconomy.prototype)
let seed = 89431
const random = max => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max

function militaryWorld(memories) {
  const ai = {
    now: 100000,
    config: { units: {}, buildings: {} },
    scans: 0,
    getNow() {
      return this.now
    },
    getHomeAnchor: () => ({ i: 0, j: 0 }),
    getEnemyMemories({ family, freshWithin = Infinity }) {
      this.scans++
      return memories.filter(memory => memory.family === family && this.now - memory.lastSeenAt <= freshWithin)
    },
  }
  const strategy = { difficultyConfig: {}, areLandConnected: (_home, memory) => memory.i >= 0 }
  return {
    ai,
    optimized: new AIMilitary(ai, strategy),
    reference: Object.assign(new ReferenceMilitary(), { ai, strategy }),
  }
}

function memory(id, i, j, family = 'unit') {
  return {
    i,
    j,
    family,
    visible: true,
    lastSeenAt: 100000,
    hitPoints: 35,
    totalHitPoints: 50,
    // Deliberately different live coordinates: hidden movement must not leak.
    instance: {
      label: String(id),
      i: i + 80,
      j: j + 80,
      family,
      type: 'Soldier',
      hitPoints: 35,
      totalHitPoints: 50,
      meleeAttack: 4,
      isBuilt: true,
    },
  }
}

test('indexed local threats and target decisions exactly match the original across changing memories', () => {
  for (let world = 0; world < 100; world++) {
    const memories = Array.from({ length: 60 }, (_, id) => {
      const m = memory(id, random(50) - 25, random(50) - 25, id % 4 ? 'unit' : 'building')
      m.visible = random(3) !== 0
      m.lastSeenAt -= [0, 20000, 20001, 45000, 45001][random(5)]
      m.instance.hitPoints = random(60)
      m.instance.isDead = random(20) === 0
      m.instance.isDestroyed = random(25) === 0
      return m
    })
    const { ai, optimized, reference } = militaryWorld(memories)
    const score = optimized.scoreEnemyTarget.bind(optimized)
    optimized.scoreEnemyTarget = (target, center, index) => {
      const actual = score(target, center, index)
      assert.equal(actual, reference.scoreEnemyTarget(target, center))
      return actual
    }
    for (let step = 0; step < 3; step++) {
      const center = { i: random(20) - 10, j: random(20) - 10 }
      for (const m of memories) {
        assert.equal(optimized.estimateLocalThreat(m), reference.estimateLocalThreat(m))
        assert.equal(optimized.scoreEnemyTarget(m, center), reference.scoreEnemyTarget(m, center))
      }
      for (const landOnly of [false, true]) {
        assert.equal(optimized.getBestEnemyTarget([center], landOnly), reference.getBestEnemyTarget([center], landOnly))
      }
      ai.now++
      memories[0].visible = !memories[0].visible
      memories[1].i += 9
      memories[2].hitPoints = 1
      memories[3].instance.isDead = true
      memories.splice(4, 1, memory('replacement', 0, 0))
    }
  }
})

test('target scoring shares memory scans and combat power without changing tie order or radius boundaries', () => {
  const memories = Array.from({ length: 80 }, (_, id) => memory(id, id % 3, 0))
  const { ai, optimized, reference } = militaryWorld(memories)
  let powerCalls = 0
  const originalPower = optimized.getCombatPower.bind(optimized)
  optimized.getCombatPower = entity => {
    powerCalls++
    return originalPower(entity)
  }
  const expected = reference.getBestEnemyTarget()
  const oldScans = ai.scans
  ai.scans = 0
  assert.equal(optimized.getBestEnemyTarget(), expected)
  assert.equal(ai.scans, 4)
  assert.ok(oldScans > 100)
  assert.equal(powerCalls, memories.length)
  const ties = militaryWorld([memory('first', 0, 0), memory('second', 0, 0)])
  assert.equal(ties.optimized.getBestEnemyTarget().label, 'first')
  for (const position of [
    { i: 8, j: 0 },
    { i: 8.001, j: 0 },
    { i: -8, j: 0 },
  ]) {
    assert.equal(ties.optimized.estimateLocalThreat(position), ties.reference.estimateLocalThreat(position))
  }
})

test('shared food factors preserve exact scores and worker allocation, including upgrades and depleted sources', () => {
  const ai = { config: { units: { Villager: { gatheringRate: {} } } } }
  const optimized = new AIEconomy(ai)
  const reference = Object.assign(new ReferenceEconomy(), { ai })
  for (let world = 0; world < 300; world++) {
    ai.config.units.Villager.gatheringRate = world % 2 ? {} : { hunter: 0.63, fisher: 0.8, farmer: 0, forager: 0.54 }
    const source = () => ({
      i: random(80) - 40,
      j: random(80) - 40,
      quantity: random(300) - 10,
      hitPoints: random(60),
      totalHitPoints: random(80),
      type: random(8) ? 'Gazelle' : 'Elephant',
    })
    const sources = Object.fromEntries(
      ['animals', 'berries', 'carcasses', 'farms', 'fish', 'meatDrops', 'plantDrops'].map(key => [
        key,
        Array.from({ length: random(15) }, source),
      ])
    )
    const counts = Object.fromEntries(['berry', 'carcass', 'farm', 'fish', 'hunt'].map(type => [type, random(8)]))
    for (const maxWorkers of [0, 1, 7, 25, 100]) {
      assert.deepEqual(
        optimized.getFoodWorkerTargets(maxWorkers, sources, counts),
        reference.getFoodWorkerTargets(maxWorkers, sources, counts)
      )
    }
    for (const type of Object.keys(counts)) {
      const value = source()
      if (world % 3 === 0) {
        delete value.quantity
        value.totalQuantity = 180
      }
      for (let slot = 0; slot < 4; slot++) {
        assert.equal(
          optimized.getFoodSourceScore(type, value, sources.meatDrops, slot, 3),
          reference.getFoodSourceScore(type, value, sources.meatDrops, slot, 3)
        )
      }
    }
  }
})

test('food allocation computes distance once per source instead of once per worker slot', () => {
  const ai = { config: {} }
  const optimized = new AIEconomy(ai)
  const reference = Object.assign(new ReferenceEconomy(), { ai })
  const sources = {
    berries: [{ i: 1, j: 2, quantity: 150 }],
    carcasses: [{ i: 3, j: 4, quantity: 225 }],
    animals: [{ i: 5, j: 6, hitPoints: 40, totalHitPoints: 40 }],
    farms: [],
    fish: [],
    meatDrops: [{ i: 0, j: 0 }],
    plantDrops: [{ i: 8, j: 8 }],
  }
  const counts = { berry: 0, carcass: 0, farm: 0, fish: 0, hunt: 0 }
  const calls = []
  for (const economy of [reference, optimized]) {
    let distances = 0
    const distance = economy.getNearestDropDistance.bind(economy)
    economy.getNearestDropDistance = (...args) => {
      distances++
      return distance(...args)
    }
    economy.getFoodWorkerTargets(7, sources, counts)
    calls.push(distances)
  }
  assert.deepEqual(calls, [9, 3])
  sources.meatDrops[0].i = 100
  sources.animals[0].hitPoints = 1
  assert.deepEqual(
    optimized.getFoodWorkerTargets(7, sources, counts),
    reference.getFoodWorkerTargets(7, sources, counts)
  )
})
