const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')

const mocks = {
  '../constants': {
    ACTION_TYPES: {},
    BUILDING_TYPES: {},
    FAMILY_TYPES: { building: 'building', unit: 'unit' },
    UNIT_TYPES: { villager: 'Villager' },
    WORK_TYPES: {},
  },
  '../lib': {},
}
const { AIStrategy } = load(path.join(__dirname, '../app/ai/AIStrategy.ts'), mocks)

test('production uses the difficulty caps and stops at each target', () => {
  for (const [difficulty, total] of [
    ['easy', 29],
    ['medium', 43],
    ['hard', 58],
  ]) {
    const orders = []
    const building = { buyUnit: type => (orders.push(type), true) }
    const ai = { config: { units: {} } }
    const strategy = new AIStrategy(ai, difficulty)
    strategy.applyConfig(ai)
    strategy.getEconomicDemand = () => ({})
    strategy.handleNavalActions = () => 0
    const caps = [ai.maxInfantryByAge, ai.maxArcherByAge, ai.maxCavalryByAge, ai.maxHopliteByAge]
    assert.equal(
      caps.reduce((sum, cap) => sum + cap[3], 0),
      total
    )
    assert.equal(ai.maxArcherByAge[0], 0)
    assert.equal(ai.maxHopliteByAge[1], 0)
    const snapshot = {
      villagers: [],
      maxVillagers: 0,
      towncenters: [],
      infantry: Array(ai.maxInfantryByAge[3]).fill({}),
      maxInfantry: ai.maxInfantryByAge[3],
      archers: Array(ai.maxArcherByAge[3]).fill({}),
      maxArcher: ai.maxArcherByAge[3],
      cavalry: Array(ai.maxCavalryByAge[3]).fill({}),
      maxCavalry: ai.maxCavalryByAge[3],
      hoplites: Array(ai.maxHopliteByAge[3]).fill({}),
      maxHoplite: ai.maxHopliteByAge[3],
      barracks: [building],
      archeryRanges: [building],
      stables: [building],
      academies: [building],
      infantryUnit: 'Clubman',
      archerUnit: 'Bowman',
    }
    assert.equal(strategy.handleProductionActions(snapshot), 0)
    assert.deepEqual(orders, [])
    snapshot.infantry.pop()
    assert.equal(strategy.handleProductionActions(snapshot), 1)
    assert.deepEqual(orders, ['Clubman'])
  }
})

for (const difficulty of ['easy', 'medium', 'hard']) {
  for (const regroup of [false, true]) {
    test(`${difficulty}: ${regroup ? 'regrouped' : 'fresh'} waves respect the full cooldown`, () => {
      const ai = {
        age: 3,
        phase: 'attack',
        now: 1000,
        lastAttackWaveAt: 1000,
        getNow() {
          return this.now
        },
        getEnemyMemories: () => [{}],
      }
      const strategy = new AIStrategy(ai, difficulty)
      ai.strategy = strategy
      strategy.needsNavalTransport = () => false
      const military = strategy.military
      const orders = []
      Object.assign(military, {
        handleActiveNavalOperation: () => 0,
        maybeStartNavalTransportAttack: () => 0,
        getDefenseTargets: () => [],
        getGroupCombatPower: () => 1000,
        splitAttackForce: units => ({ attackers: units }),
        getBestEnemyTarget: () => ({}),
        canCommitToTarget: () => true,
        hasActiveAssault: () => true,
        sendToAttack: () => orders.push(ai.now),
      })
      const army = Array.from({ length: 12 }, () => ({}))
      const options = {
        waitingMilitary: regroup ? [] : army,
        inactifMilitary: regroup ? army : [],
        howManySoldiersBeforeAttack: strategy.difficultyConfig.attackThreshold,
      }
      const cooldown = strategy.difficultyConfig.attackCooldownMs
      for (let wave = 0; wave < 2; wave++) {
        const dueAt = ai.lastAttackWaveAt + cooldown
        ai.now = dueAt - 1
        assert.equal(military.handleActions(options), 0)
        assert.equal(orders.length, wave)
        ai.now = dueAt
        assert.equal(military.handleActions(options), 1)
        assert.equal(orders.length, wave + 1)
        assert.equal(ai.lastAttackWaveAt, dueAt)
      }
    })
  }
}
