const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const babel = require('@babel/core')

function loadAIPlayer(libOverrides = {}) {
  const filename = path.join(__dirname, '../app/classes/players/AIPlayer.ts')
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }], '@babel/preset-typescript'],
  })
  const mocks = {
    './Player': { Player: class {} },
    '../../lib': libOverrides,
    '../../constants': {
      ACTION_TYPES: { attack: 'attack' },
      BUILDING_TYPES: { townCenter: 'TownCenter' },
      FAMILY_TYPES: { animal: 'animal', building: 'building', unit: 'unit' },
      PLAYER_TYPES: {},
      RESOURCE_TYPES: {},
      UNIT_TYPES: { villager: 'Villager' },
    },
    '../../ai/AIStrategy': { AIStrategy: class {} },
    '../../ai/AIEconomy': { AIEconomy: class {} },
    '../../ai/AICommander': { AICommander: class {} },
    '../../ai/unitGroups': {},
  }
  const module = { exports: {} }
  new Function('module', 'exports', 'require', code)(module, module.exports, request => {
    if (Object.hasOwn(mocks, request)) return mocks[request]
    if (/\/(frameCache|SpatialIndex|Traversal|RevisionSet)$/.test(request))
      return require('./helpers/load-ts.cjs')(path.resolve(path.dirname(filename), request + '.ts'))
    return require(request)
  })
  return module.exports.AI
}

test('a remote skirmish does not pull distant idle soldiers into defense', () => {
  const AI = loadAIPlayer()
  const ai = Object.create(AI.prototype)
  const target = { label: 'worker', i: 0, j: 0, type: 'Villager', family: 'unit' }
  const hostile = { label: 'raider', i: 1, j: 1, type: 'Soldier', family: 'unit' }
  const orders = []
  const nearby = { label: 'nearby', i: 4, j: 0, sendTo: enemy => orders.push(['nearby', enemy.label]) }
  const distant = { label: 'distant', i: 80, j: 80, sendTo: enemy => orders.push(['distant', enemy.label]) }
  const profile = {
    hostileAnimals: [],
    hostileMilitary: [hostile],
    hostileVillagers: [],
    isCriticalBuilding: false,
    isDirectVillageAssault: false,
    isNearHome: false,
    isRemoteVillagerIncident: true,
    shouldRecallAssaultUnits: false,
  }
  ai.getActiveThreats = () => [{ target, hostiles: [hostile], profile }]
  ai.getDefensePowerNeed = () => 1
  ai.strategy = { military: { getCombatPower: () => 1 } }

  assert.equal(ai.handleThreatResponses({ villagers: [], waitingMilitary: [distant, nearby], assaultMilitary: [] }), 1)
  assert.deepEqual(orders, [['nearby', 'raider']])
})

// Previous preparation path: cleanup in step, cleanup in getActiveThreats,
// then another neighborhood query when constructing each active threat.
function referenceCleanup(ai) {
  const now = ai.getNow()
  for (const [key, threat] of ai.threatenedTargets) {
    const target = threat.target
    if (!target || target.isDead || target.isDestroyed || target.owner?.label !== ai.label) {
      ai.threatenedTargets.delete(key)
      continue
    }
    const hostiles = ai.getVisibleHostilesNear(target)
    if (hostiles.length) {
      threat.lastSeenAt = now
      threat.attacker = hostiles[0]
      threat.attackerFamily = hostiles[0].family
      threat.attackerType = hostiles[0].type ?? ''
      continue
    }
    if (now - threat.lastSeenAt > 8000) ai.threatenedTargets.delete(key)
  }
}

function referenceActiveThreats(ai) {
  referenceCleanup(ai)
  return [...ai.threatenedTargets.values()]
    .filter(threat => threat?.target && !threat.target.isDead && !threat.target.isDestroyed)
    .map(threat => {
      const hostiles = ai.getVisibleHostilesNear(threat.target)
      return { ...threat, hostiles, profile: ai.getThreatProfile({ ...threat, hostiles }) }
    })
    .filter(threat => threat.target && threat.hostiles.length > 0)
    .sort((a, b) => b.profile.priority - a.profile.priority)
}

function makeDefenseAI() {
  const AI = loadAIPlayer({
    findInstancesInSight: (origin, predicate) => (origin.context.hostiles.get(origin.label) || []).filter(predicate),
  })
  const ai = Object.create(AI.prototype)
  Object.assign(ai, {
    label: 'defender',
    now: 10000,
    difficultyConfig: {},
    scans: [],
    context: { hostiles: new Map() },
    threatenedTargets: new Map(),
    getNow() {
      return this.now
    },
    views: { isVisible: () => true },
    isEnemy: owner => owner?.label === 'enemy',
    getHomeAnchor: () => ({ i: 0, j: 0 }),
    strategy: { military: { getCombatPower: () => 10, getGroupCombatPower: units => units.length * 10 } },
  })
  const query = ai.getVisibleHostilesNear.bind(ai)
  ai.getVisibleHostilesNear = target => {
    ai.scans.push(target.label)
    return query(target)
  }
  ai.addThreat = (label, i = 0, overrides = {}) => {
    const target = { label, i, j: 0, owner: { label: ai.label }, type: 'Villager', family: 'unit', ...overrides }
    const attacker = {
      label: `enemy-${label}`,
      i: i + 1,
      j: 0,
      owner: { label: 'enemy' },
      type: 'Soldier',
      family: 'unit',
      hitPoints: 40,
    }
    ai.threatenedTargets.set(label, { target, attacker, attackerType: attacker.type, count: 1, lastSeenAt: 2000 })
    ai.context.hostiles.set(label, [attacker])
    return target
  }
  return ai
}

test('one defensive scan per valid threat preserves cleanup, hostile order, priorities and expiry boundaries', () => {
  const ai = makeDefenseAI()
  ai.addThreat('first')
  ai.addThreat('tie')
  ai.addThreat('town', 0, { type: 'TownCenter', family: 'building' })
  ai.addThreat('boundary')
  ai.addThreat('expired')
  ai.addThreat('dead', 0, { isDead: true })
  ai.addThreat('destroyed', 0, { isDestroyed: true })
  ai.addThreat('converted', 0, { owner: { label: 'other' } })
  ai.context.hostiles.set('boundary', [])
  ai.context.hostiles.set('expired', [])
  ai.threatenedTargets.get('expired').lastSeenAt = 1999
  const firstAttacker = ai.context.hostiles.get('first')[0]
  ai.context.hostiles.get('first').push({ ...firstAttacker, label: 'second-attacker' })
  const original = new Map([...ai.threatenedTargets].map(([key, value]) => [key, { ...value }]))
  referenceCleanup(ai)
  const expected = referenceActiveThreats(ai)
  const expectedStored = new Map(ai.threatenedTargets)
  assert.equal(ai.scans.filter(label => label === 'first').length, 3)
  ai.threatenedTargets = original
  ai.scans.length = 0
  const actual = ai.getActiveThreats()
  assert.deepEqual(actual, expected)
  assert.deepEqual(ai.threatenedTargets, expectedStored)
  assert.deepEqual(ai.scans, ['first', 'tie', 'town', 'boundary', 'expired'])
  assert.equal(actual.find(threat => threat.target.label === 'first').hostiles[0], firstAttacker)
  assert.ok(ai.threatenedTargets.has('boundary'))
  assert.ok(!ai.threatenedTargets.has('expired'))
  ai.now++
  ai.getActiveThreats()
  assert.ok(!ai.threatenedTargets.has('boundary'))
})

test('successive defensive preparations refresh visibility, deaths, replacement and ownership at the same game time', () => {
  const ai = makeDefenseAI()
  const target = ai.addThreat('worker')
  assert.equal(ai.getActiveThreats().length, 1)
  ai.views.isVisible = () => false
  assert.equal(ai.getActiveThreats().length, 0)
  ai.views.isVisible = () => true
  const attacker = ai.context.hostiles.get('worker')[0]
  attacker.isDead = true
  assert.equal(ai.getActiveThreats().length, 0)
  const replacement = { ...attacker, label: 'replacement', isDead: false }
  ai.context.hostiles.set('worker', [replacement])
  assert.equal(ai.getActiveThreats()[0].hostiles[0], replacement)
  target.owner = { label: 'other' }
  assert.equal(ai.getActiveThreats().length, 0)
  assert.equal(ai.threatenedTargets.size, 0)
  ai.addThreat('new-worker')
  ai.views.isVisible = () => {
    throw new Error('interrupted preparation')
  }
  assert.throws(() => ai.getActiveThreats(), /interrupted preparation/)
  ai.views.isVisible = () => true
  assert.equal(ai.getActiveThreats()[0].target.label, 'new-worker')
})

test('defensive orders match the original when an order changes nearby hostiles', () => {
  const run = legacy => {
    const ai = makeDefenseAI()
    ai.addThreat('home', 0)
    ai.addThreat('remote', 40)
    const orders = []
    const soldiers = [0, 40].map((i, index) => ({
      label: `soldier-${index}`,
      i,
      j: 0,
      sendTo: (enemy, action) => {
        orders.push([index, enemy.label, action])
        ai.context.hostiles.set('remote', [
          {
            label: 'new-raider',
            i: 41,
            j: 0,
            family: 'unit',
            type: 'Soldier',
            hitPoints: 40,
            owner: { label: 'enemy' },
          },
        ])
      },
    }))
    if (legacy) {
      referenceCleanup(ai)
      ai.getActiveThreats = () => referenceActiveThreats(ai)
    }
    const actions = ai.handleThreatResponses({ villagers: [], waitingMilitary: soldiers, assaultMilitary: [] })
    const scans = ai.scans.length
    assert.equal(ai.getActiveThreats().find(threat => threat.target.label === 'remote').hostiles[0].label, 'new-raider')
    return { actions, orders, scans }
  }
  const before = run(true),
    after = run(false)
  assert.deepEqual(after.orders, [
    [0, 'enemy-home', 'attack'],
    [1, 'enemy-remote', 'attack'],
  ])
  assert.deepEqual(after.orders, before.orders)
  assert.equal(after.actions, before.actions)
  assert.equal(before.scans, 6)
  assert.equal(after.scans, 2)
})
