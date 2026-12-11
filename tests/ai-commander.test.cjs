const assert = require('node:assert/strict')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const buildings = require('../public/assets/data/gameplay/buildings.json')
const units = require('../public/assets/data/gameplay/units.json')
const constants = load('./app/constants/entities.ts')
const mocks = { '../constants': constants, '../lib': {} }
const { AIStrategy } = load('./app/ai/AIStrategy.ts', mocks)
const { AICommander } = load('./app/ai/AICommander.ts', mocks)

function world() {
  const visible = new Set()
  const enemy = { label: 'enemy', buildings: [] }
  const orders = []
  const objects = new Map()
  let serial = 0
  const ai = {
    label: 'bot',
    i: 10,
    j: 10,
    age: 1,
    phase: 'attack',
    now: 0,
    wood: 2000,
    food: 831,
    gold: 500,
    stone: 150,
    population: 30,
    populationMax: 40,
    units: [],
    buildings: [],
    technologies: [],
    config: { units, buildings },
    techs: require('../public/assets/data/technologies/technologies.json'),
    getNow() {
      return this.now
    },
    enemyPlayers: () => [enemy],
    isEnemy: owner => owner?.label === enemy.label,
    getLivingUnitsByType(type) {
      return this.units.filter(unit => unit.type === type && unit.hitPoints > 0)
    },
    getHomeAnchor() {
      return this.buildings.find(b => b.type === 'TownCenter' && b.hitPoints > 0) || this.units[0]
    },
    buildingsByTypes(types) {
      return this.buildings.filter(b => types.includes(b.type) && !b.isDead)
    },
    views: { isVisible: (i, j) => visible.has(`${i},${j}`), isViewed: () => false },
    memories: [],
    reports: [],
    getEnemyMemories({ family, visibleOnly, freshWithin = Infinity } = {}) {
      return this.memories.filter(
        m => (!family || m.family === family) && (!visibleOnly || m.visible) && this.now - m.lastSeenAt <= freshWithin
      )
    },
    getActiveThreats() {
      return this.reports
    },
    getVisibleHostilesNear: () => [],
    context: {
      map: {
        size: 99,
        grid: Array.from({ length: 100 }, (_, i) =>
          Array.from({ length: 100 }, (_, j) => ({ i, j, category: 'Land' }))
        ),
        getIndexedChildByLabel: label => objects.get(label),
      },
    },
  }
  ai.strategy = new AIStrategy(ai, 'hard')
  ai.strategy.applyConfig(ai)
  ai.commander = new AICommander(ai, ai.strategy.military)
  ai.commander.state.style = 'balanced'
  function entity(type, owner = ai, i = 10, j = 10) {
    const config = buildings[type] || units[type] || { totalHitPoints: 100, meleeAttack: 12, speed: 1 }
    const unit = {
      ...config,
      type,
      label: `${type}-${serial++}`,
      i,
      j,
      family: buildings[type] ? 'building' : 'unit',
      owner,
      isBuilt: true,
      hitPoints: config.totalHitPoints,
      inactif: true,
      path: [],
      sendTo(target, action) {
        orders.push([this.label, target.label || `${target.i},${target.j}`, action])
        this.dest = target
        this.action = action
        this.inactif = false
        this.path = action ? [] : [target]
      },
      sendToAttack(target) {
        this.sendTo(target, 'attack')
      },
      sendToBuilding(target) {
        this.sendTo(target, 'build')
      },
      sendToTree(target) {
        this.work = 'woodcutter'
        this.sendTo(target, 'chopwood')
      },
      runaway(target) {
        orders.push([this.label, 'flee', target.label])
        this.inactif = false
      },
      stop() {
        this.dest = null
        this.path = []
        this.inactif = true
        this.action = null
      },
      explore() {
        orders.push([this.label, 'explore'])
        return true
      },
    }
    objects.set(unit.label, unit)
    if (owner === ai) (unit.family === 'building' ? ai.buildings : ai.units).push(unit)
    else if (unit.family === 'building') enemy.buildings.push(unit)
    return unit
  }
  function see(unit) {
    visible.add(`${unit.i},${unit.j}`)
    ai.memories.push({
      instance: unit,
      label: unit.label,
      type: unit.type,
      family: unit.family,
      i: unit.i,
      j: unit.j,
      visible: true,
      lastSeenAt: ai.now,
      hitPoints: unit.hitPoints,
      totalHitPoints: unit.totalHitPoints,
    })
  }
  function army(n, i = 10, j = 10) {
    return Array.from({ length: n }, () => entity('Clubman', ai, i, j))
  }
  const home = entity('TownCenter')
  const base = entity('TownCenter', enemy, 70, 70)
  return {
    ai,
    enemy,
    home,
    base,
    entity,
    army,
    see,
    visible,
    orders,
    objects,
    command: ai.commander,
    military: ai.strategy.military,
  }
}

test('strategic intel knows initial bases, delays new buildings and never creates tactical memories', () => {
  const w = world()
  w.command.refreshIntel()
  assert.deepEqual(
    w.command.knownBuildings().map(m => m.label),
    [w.base.label]
  )
  assert.deepEqual(w.ai.memories, [])
  const expansion = w.entity('TownCenter', w.enemy, 80, 20)
  const barracks = w.entity('Barracks', w.enemy, 79, 24)
  w.ai.now = 2500
  w.command.refreshIntel()
  assert.equal(w.command.knownBuildings().length, 1)
  w.ai.now = 27499
  w.command.refreshIntel()
  assert.equal(w.command.knownBuildings().length, 1)
  w.ai.now = 27500
  assert.equal(w.command.knownBuildings().length, 3)
  w.base.isDead = true
  barracks.owner = w.ai
  w.ai.now = 30000
  w.command.refreshIntel()
  assert.deepEqual(
    w.command.knownBuildings().map(m => m.label),
    [expansion.label]
  )
  assert.equal(w.command.state.level, 'calm')
})

test('unseen enemy army cannot trigger defense, counter production, or defensive power', () => {
  const w = world()
  const hidden = Array.from({ length: 8 }, () => w.entity('Bowman', w.enemy, 12, 12))
  w.ai.reports = [{ target: w.home, hostiles: hidden }]
  w.command.prepare()
  assert.equal(w.command.state.level, 'calm')
  assert.equal(w.command.state.preferredUnit, 'infantry')
  assert.equal(w.military.estimateTargetDefensePower(w.base), 0)
  assert.equal(w.orders.length, 0)
})

test('civilian building HP is not military power and observed towers are counted once', () => {
  const w = world()
  w.see(w.base)
  assert.equal(w.military.getCombatPower(w.base), 0)
  assert.equal(w.military.estimateTargetDefensePower(w.base), 0)
  const tower = w.entity('WatchTower', w.enemy, 40, 40)
  w.see(tower)
  assert.equal(w.military.estimateTargetDefensePower(tower), w.military.getCombatPower(tower))
})

test('ready army launches toward unseen base, then attacks after seeing it', () => {
  const w = world()
  w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  const op = w.command.state.operation
  assert.ok(op)
  assert.equal(op.target, w.base.label)
  w.ai.now += 2500
  w.command.commandMilitary()
  assert.equal(op.stage, 'marching')
  assert.equal(w.orders.filter(order => order[2] === 'attack').length, 0)
  w.see(w.base)
  w.command.commandMilitary()
  assert.equal(op.stage, 'fighting')
  assert.ok(w.orders.some(order => order[1] === w.base.label && order[2] === 'attack'))
})

test('destroyed original base is replaced by another settlement during an operation', () => {
  const w = world()
  const expansion = w.entity('TownCenter', w.enemy, 40, 60)
  w.army(8)
  w.command.prepare()
  w.command.commandMilitary()
  const target = w.command.state.operation.target
  const destroyed = w.enemy.buildings.find(b => b.label === target)
  destroyed.isDead = true
  w.ai.now = 2500
  w.command.prepare()
  w.command.commandMilitary()
  assert.notEqual(w.command.state.operation.target, target)
  assert.ok([w.base.label, expansion.label].includes(w.command.state.operation.target))
})

test('major assault recalls an offensive army and does not send defenders back out', () => {
  const w = world()
  const soldiers = w.army(12)
  w.command.prepare()
  w.command.commandMilitary()
  soldiers.forEach(unit => {
    unit.i = 40
    unit.j = 40
  })
  const enemies = Array.from({ length: 5 }, () => w.entity('Clubman', w.enemy, 12, 10))
  enemies.forEach(w.see)
  w.ai.reports = [{ target: w.home, hostiles: enemies }]
  w.ai.now += 2500
  w.command.prepare()
  assert.equal(w.command.state.level, 'emergency')
  assert.equal(w.command.state.operation, null)
  assert.ok(soldiers.some(unit => unit.dest === enemies[0]))
  assert.ok(soldiers.every(unit => !unit.assault))
  const count = w.orders.length
  w.command.commandMilitary()
  assert.equal(w.orders.length, count)
  w.ai.reports = []
  w.ai.now += 5000
  w.command.prepare()
  assert.equal(w.command.state.level, 'emergency')
  w.ai.now += 13000
  w.command.prepare()
  assert.equal(w.command.state.level, 'calm')
})

test('villager rush mobilizes a limited local militia without recalling the distant offensive army', () => {
  const w = world()
  const soldiers = w.army(8)
  w.command.prepare()
  w.command.commandMilitary()
  soldiers.forEach(unit => {
    unit.i = 50
    unit.j = 50
  })
  const workers = Array.from({ length: 12 }, () => w.entity('Villager'))
  const raiders = [w.entity('Villager', w.enemy, 11, 10), w.entity('Villager', w.enemy, 11, 11)]
  raiders.forEach(w.see)
  w.ai.reports = [{ target: w.home, hostiles: raiders }]
  w.command.prepare()
  assert.equal(w.command.state.level, 'local')
  assert.ok(w.command.state.operation)
  const militia = workers.filter(unit => unit.action === 'attack')
  assert.ok(militia.length >= 2 && militia.length <= 6)
  assert.ok(soldiers.every(unit => !raiders.includes(unit.dest)))
})

test('defensive workers stop pursuit and return to their previous resource task', () => {
  const w = world()
  const workers = Array.from({ length: 6 }, () => w.entity('Villager'))
  const tree = { label: 'tree', i: 9, j: 9, family: 'resource', hitPoints: 10, quantity: 100 }
  w.objects.set(tree.label, tree)
  workers.forEach(worker => {
    worker.dest = tree
    worker.work = 'woodcutter'
    worker.action = 'chopwood'
  })
  const raider = w.entity('Villager', w.enemy, 11, 10)
  w.see(raider)
  w.ai.reports = [{ target: w.home, hostiles: [raider] }]
  w.command.prepare()
  const defender = workers.find(worker => worker.action === 'attack')
  assert.ok(defender)
  defender.i = 35
  w.ai.reports = []
  w.ai.now = 3000
  w.command.prepare()
  assert.notEqual(defender.dest, raider)
  w.ai.now = 11000
  w.command.prepare()
  assert.equal(defender.dest, tree)
  assert.equal(defender.work, 'woodcutter')
})

test('multiple damaged buildings under one attack do not multiply the defensive response', () => {
  const run = count => {
    const w = world()
    w.army(12)
    const raiders = [w.entity('Clubman', w.enemy, 11, 10), w.entity('Clubman', w.enemy, 11, 11)]
    raiders.forEach(w.see)
    w.ai.reports = Array.from({ length: count }, (_, n) => ({
      target: n ? w.entity('House', w.ai, 10 + n, 10) : w.home,
      hostiles: raiders,
    }))
    w.command.prepare()
    return w.orders.filter(order => order[2] === 'attack').length
  }
  assert.equal(run(1), run(4))
})

test('two attacked settlements receive distinct nearest defenders', () => {
  const w = world()
  const second = w.entity('TownCenter', w.ai, 60, 10)
  const firstArmy = w.army(5),
    secondArmy = w.army(5, 60, 10)
  const a = w.entity('Clubman', w.enemy, 12, 10),
    b = w.entity('Clubman', w.enemy, 62, 10)
  w.see(a)
  w.see(b)
  w.ai.reports = [
    { target: w.home, hostiles: [a] },
    { target: second, hostiles: [b] },
  ]
  w.command.prepare()
  assert.ok(firstArmy.some(unit => unit.dest === a))
  assert.ok(secondArmy.some(unit => unit.dest === b))
  assert.ok(firstArmy.every(unit => unit.dest !== b))
})

test('no progress cancels an operation and temporarily avoids the failed objective', () => {
  const w = world()
  w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  w.ai.now = 2500
  w.command.commandMilitary()
  w.ai.now = 35000
  w.command.commandMilitary()
  assert.equal(w.command.state.operation, null)
  assert.ok(w.command.state.failures.some(f => f.target === w.base.label))
})

test('save and restore preserve delayed discoveries, defense hold and mission on a shifted clock', () => {
  const w = world()
  w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  const newBase = w.entity('TownCenter', w.enemy, 80, 30)
  w.ai.now = 5000
  w.command.refreshIntel()
  w.command.state.defenseUntil = 15000
  const saved = JSON.parse(JSON.stringify(w.command.snapshot()))
  w.ai.now = 100000
  const restored = new AICommander(w.ai, w.military)
  restored.restore(saved)
  restored.refreshIntel()
  assert.equal(restored.state.defenseUntil, 110000)
  assert.equal(restored.state.operation.target, saved.state.operation.target)
  assert.equal(
    restored.knownBuildings().some(m => m.label === newBase.label),
    false
  )
  w.ai.now = 125000
  restored.refreshIntel()
  assert.equal(
    restored.knownBuildings().some(m => m.label === newBase.label),
    true
  )
  restored.state.intel[0].i = 1
  assert.notEqual(saved.state.intel[0].i, 1)
})

test('old saves obtain current bases without requiring a previous command state', () => {
  const w = world()
  w.command.restore(undefined)
  w.command.prepare()
  assert.equal(w.command.knownBuildings()[0].label, w.base.label)
})

test('age savings protect the complete budget and release it during an emergency', () => {
  const w = world()
  for (let i = 0; i < 24; i++) w.entity('Villager')
  const reserve = w.ai.strategy.getAgeUpReserve()
  assert.equal(reserve.food, 850)
  assert.equal(w.ai.strategy.canSpendWithReserve({ food: 50 }, reserve), false)
  w.ai.food = 900
  assert.equal(w.ai.strategy.canSpendWithReserve({ food: 50 }, reserve), true)
  w.command.state.level = 'emergency'
  assert.deepEqual(w.ai.strategy.getAgeUpReserve(), {})
})

test('production budgets account for queued troops and cannot drain the bank into long queues', () => {
  const w = world()
  let bought = 0
  const barracks = {
    queue: ['Clubman', 'Clubman'],
    buyUnit: () => {
      bought++
      return true
    },
  }
  assert.equal(w.ai.strategy.buyUnits(0, 16, [barracks], 'Clubman'), 0)
  assert.equal(bought, 0)
  barracks.queue.pop()
  assert.equal(w.ai.strategy.buyUnits(0, 16, [barracks], 'Clubman'), 1)
  w.ai.strategy.handleNavalActions = () => 0
  const snapshot = {
    villagers: [],
    maxVillagers: 0,
    towncenters: [],
    infantry: Array(15).fill({}),
    maxInfantry: 16,
    barracks: [barracks],
    infantryUnit: 'Clubman',
    archers: [],
    maxArcher: 0,
    archeryRanges: [],
    archerUnit: 'Bowman',
    cavalry: [],
    maxCavalry: 0,
    stables: [],
    hoplites: [],
    maxHoplite: 0,
    academies: [],
  }
  assert.equal(w.ai.strategy.handleProductionActions(snapshot), 0)
  assert.equal(bought, 1)
})

test('military adaptation uses observed composition and waits between changes', () => {
  const w = world()
  w.command.adaptProduction()
  Array.from({ length: 4 }, () => w.entity('Bowman', w.enemy, 50, 50)).forEach(w.see)
  w.ai.now = 5000
  w.command.adaptProduction()
  assert.equal(w.command.state.preferredUnit, 'infantry')
  w.ai.now = 30000
  w.command.adaptProduction()
  assert.equal(w.command.state.preferredUnit, 'cavalry')
})

test('island buildings inform transport planning without entering tactical memory', () => {
  const w = world()
  w.command.refreshIntel()
  w.ai.strategy.getLandAccessDiagnostic = () => ({ reachable: false, reason: 'no_land_path' })
  assert.equal(w.ai.strategy.needsNavalTransport(7), true)
  assert.equal(w.ai.strategy.getPrimaryTransportTarget().label, w.base.label)
  assert.deepEqual(w.ai.memories, [])
})

test('a moving army can take a long detour without being declared stuck', () => {
  const w = world()
  const soldiers = w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  w.ai.now = 2500
  w.command.commandMilitary()
  const original = w.command.state.operation
  for (let step = 1; step <= 8; step++) {
    soldiers.forEach(unit => {
      unit.i -= 1
    })
    w.ai.now += 10000
    w.command.commandMilitary()
    assert.equal(w.command.state.operation, original)
  }
})

test('reinforcements join an offensive without consuming the home reserve', () => {
  const w = world()
  w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  w.ai.now = 2500
  w.command.commandMilitary()
  const op = w.command.state.operation
  const initial = op.units.length
  w.army(4)
  w.ai.now = 20000
  w.command.commandMilitary()
  assert.ok(op.units.length > initial)
  assert.ok(w.ai.units.some(unit => !op.units.includes(unit.label)))
})

test('wounded attackers are withdrawn and cannot immediately rejoin the offensive', () => {
  const w = world()
  w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  const wounded = w.ai.units.find(unit => w.command.state.operation.units.includes(unit.label))
  wounded.hitPoints = 1
  w.ai.now = 2500
  w.command.commandMilitary()
  assert.equal(w.command.isAssigned(wounded), true)
  assert.equal(wounded.assault, false)
  assert.equal(w.command.state.operation.units.includes(wounded.label), false)
})

test('destroying every building does not declare victory and rebuilding creates a new objective', () => {
  const w = world()
  w.army(7)
  w.command.prepare()
  w.command.commandMilitary()
  w.base.isDead = true
  w.ai.now = 2500
  w.command.prepare()
  w.command.commandMilitary()
  assert.equal(w.command.knownBuildings().length, 0)
  const newBase = w.entity('TownCenter', w.enemy, 80, 20)
  w.ai.now = 5000
  w.command.refreshIntel()
  w.ai.now = 30000
  w.command.prepare()
  w.ai.units.forEach(unit => unit.stop())
  w.command.commandMilitary()
  assert.equal(w.command.state.operation.target, newBase.label)
})

test('a new economic bottleneck triggers farms even when known natural food is abundant', () => {
  const w = world()
  w.ai.strategy.getNavalOpportunity = () => ({})
  w.ai.foundedAnimals = new Set()
  w.ai.foundedDeadAnimals = new Set()
  w.ai.foundedFish = new Set()
  w.ai.foundedBerrybushs = new Set(Array.from({ length: 10 }, (_, n) => ({ i: 10, j: 10 + n, quantity: 100 })))
  const workers = Array.from({ length: 20 }, () => w.entity('Villager'))
  assert.equal(w.ai.strategy.shouldBuyFarm({ villagers: workers, farms: [] }), true)
})
