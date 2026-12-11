const assert = require('node:assert/strict')
const test = require('node:test')
const { world, constants, lib, unitMocks, load, app, A, W, U, F } = require('./helpers/unit-world.cjs')
const { ActionScheduler } = load(app('lib/ActionScheduler.ts'))
const { Instance } = load(app('classes/Instance.ts'), {
  '../constants': constants,
  '../lib': lib,
  'pixi.js': { Container: class {} },
})
const mocks = {
  ...unitMocks,
  '../Instance': { Instance },
  '../../ui/UnitInterface': {},
  '../../ui/BuildingInterface': {},
  './BuildingLifecycle': {},
  './BuildingProduction': {},
  '../Projectile': {
    Projectile: class {
      constructor(options) {
        Object.assign(this, options)
      }
    },
  },
}
const { Unit } = load(app('classes/unit/index.ts'), mocks)
const { UnitCombat } = load(app('classes/unit/UnitCombat.ts'), mocks)
const { AnimalCombat } = load(app('classes/animal/AnimalCombat.ts'), mocks)
const { AnimalMovement } = load(app('classes/animal/AnimalMovement.ts'), mocks)
const { Building } = load(app('classes/building/index.ts'), mocks)
const { BuildingCombat } = load(app('classes/building/BuildingCombat.ts'), mocks)

function arena(props = {}) {
  const w = world()
  let paused = false
  const scheduler = new ActionScheduler({ ticker: { add() {}, remove() {} } }, () => paused)
  const shots = []
  w.map.addChild = shot => shots.push(shot)
  const unit = w.unit(10, 10, {
    type: U.clubman,
    work: W.attacker,
    meleeAttack: 4,
    rateOfFire: 1,
    actionLocked: false,
    ...props,
  })
  unit.context.scheduler = scheduler
  unit.unitCombat = new UnitCombat(unit)
  unit.isAttacked = Unit.prototype.isAttacked.bind(unit)
  unit.startInterval = Unit.prototype.startInterval.bind(unit)
  unit.stopInterval = Instance.prototype.stopInterval.bind(unit)
  unit.queueOrder = Unit.prototype.queueOrder.bind(unit)
  unit.flushPendingOrder = Unit.prototype.flushPendingOrder.bind(unit)
  const targets = [9, 11].map(i =>
    w.entity(i, 10, {
      family: F.unit,
      type: U.clubman,
      owner: { label: 'enemy' },
      hitPoints: 100,
      totalHitPoints: 100,
    })
  )
  return {
    ...w,
    unit,
    targets,
    scheduler,
    shots,
    pause: value => {
      paused = value
    },
  }
}

test('surrounded units retain a valid target and keep dealing damage while reporting every threat', () => {
  const { unit, targets, scheduler, owner } = arena()
  let threats = 0
  owner.reportThreat = victim => {
    assert.equal(victim, unit)
    threats++
  }
  unit.sendTo(targets[0], A.attack)
  const degree = unit.degree
  for (let i = 0; i < 10; i++) {
    scheduler._tick(400)
    unit.isAttacked(targets[(i + 1) % 2])
    assert.equal(unit.dest, targets[0])
    assert.equal(unit.degree, degree)
  }
  assert.equal(threats, 10)
  assert.equal(targets[0].hitPoints, 84)
  assert.equal(targets[1].hitPoints, 100)
})

test('retaliation can replace a dead, destroyed, friendly or out-of-range target', () => {
  for (const reason of ['dead', 'destroyed', 'friendly', 'outOfRange']) {
    const { unit, targets, moveTarget, owner } = arena()
    unit.sendTo(targets[0], A.attack)
    if (reason === 'dead') targets[0].die()
    if (reason === 'destroyed') targets[0].isDestroyed = true
    if (reason === 'friendly') targets[0].owner = owner
    if (reason === 'outOfRange') moveTarget(targets[0], 0, 0)
    unit.isAttacked(targets[1])
    assert.equal(unit.dest, targets[1], reason)
  }
})

test('manual melee retargets preserve both the first windup and the cooldown after a hit', () => {
  const { unit, targets, scheduler } = arena()
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(600)
  unit.sendTo(targets[1], A.attack)
  scheduler._tick(399)
  assert.equal(targets[1].hitPoints, 100)
  scheduler._tick(1)
  assert.equal(targets[1].hitPoints, 96)
  scheduler._tick(500)
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(499)
  assert.equal(targets[0].hitPoints, 100)
  scheduler._tick(1)
  assert.equal(targets[0].hitPoints, 96)
  scheduler._tick(1000)
  assert.equal(targets[0].hitPoints, 92)
})

test('killing a target does not allow an immediate second melee hit', () => {
  const { unit, targets, scheduler } = arena()
  targets[0].hitPoints = 4
  unit.affectNewDest = () => unit.sendTo(targets[1], A.attack)
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(1000)
  assert.equal(targets[0].isDead, true)
  assert.equal(unit.dest, targets[1])
  assert.equal(targets[1].hitPoints, 100)
  scheduler._tick(999)
  assert.equal(targets[1].hitPoints, 100)
  scheduler._tick(1)
  assert.equal(targets[1].hitPoints, 96)
})

test('stopping cancels attacks but elapsed cooldown remains available on resuming', () => {
  const { unit, targets, scheduler } = arena()
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(1000)
  unit.stop()
  scheduler._tick(2000)
  assert.equal(targets[0].hitPoints, 96)
  unit.sendTo(targets[1], A.attack)
  assert.equal(targets[1].hitPoints, 96)
  scheduler._tick(999)
  assert.equal(targets[1].hitPoints, 96)
  scheduler._tick(1)
  assert.equal(targets[1].hitPoints, 92)
})

test('pause freezes the remaining cooldown across retargeting', () => {
  const { unit, targets, scheduler, pause } = arena()
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(400)
  pause(true)
  scheduler._tick(5000)
  pause(false)
  unit.sendTo(targets[1], A.attack)
  scheduler._tick(599)
  assert.equal(targets[1].hitPoints, 100)
  scheduler._tick(1)
  assert.equal(targets[1].hitPoints, 96)
})

test('uneven frame durations do not drop every other attack', () => {
  const { unit, targets, scheduler } = arena()
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(1008)
  scheduler._tick(992)
  scheduler._tick(1008)
  assert.equal(targets[0].hitPoints, 88)
})

for (const type of [U.bowman, 'ScoutShip']) {
  test(`${type} preserves its fire rate when a queued order changes target after the animation`, () => {
    const { unit, targets, scheduler, shots } = arena({ type, range: 5, pierceAttack: 3 })
    unit.sendTo(targets[0], A.attack)
    assert.equal(shots.length, 1)
    scheduler._tick(400)
    unit.sendTo(targets[1], A.attack)
    assert.equal(unit.dest, targets[0])
    unit.sprite.onComplete()
    assert.equal(unit.dest, targets[1])
    assert.equal(shots.length, 1)
    scheduler._tick(599)
    assert.equal(shots.length, 1)
    scheduler._tick(1)
    assert.equal(shots.length, 2)
    assert.equal(shots[1].target, targets[1])
  })
}

test('an overdue queued ranged attack retains its own animation lock and completion callback', () => {
  const { unit, targets, scheduler, shots } = arena({ type: U.bowman, range: 5 })
  unit.sendTo(targets[0], A.attack)
  scheduler._tick(1200)
  assert.equal(shots.length, 1)
  unit.sendTo(targets[1], A.attack)
  unit.sprite.onComplete()
  assert.equal(shots.length, 2)
  assert.equal(unit.actionLocked, true)
  assert.equal(unit.sprite.loop, false)
  unit.sprite.onComplete()
  assert.equal(unit.actionLocked, false)
})

test('animals retain adjacent victims and preserve attack timing through explicit retargets', () => {
  const { unit: animal, targets, scheduler } = arena({ family: F.animal, type: 'Lion', strategy: 'attack' })
  const combat = new AnimalCombat(animal)
  const movement = new AnimalMovement(animal)
  animal.getAction = combat.getAction.bind(combat)
  animal.sendTo = movement.sendTo.bind(movement)
  animal.sendTo(targets[0], A.attack)
  scheduler._tick(400)
  combat.isAttacked(targets[1])
  assert.equal(animal.dest, targets[0])
  animal.sendTo(targets[0], A.attack) // A redundant order must not cancel the running timer.
  scheduler._tick(600)
  assert.equal(targets[0].hitPoints, 96)
  scheduler._tick(600)
  animal.sendTo(targets[1], A.attack)
  scheduler._tick(399)
  assert.equal(targets[1].hitPoints, 100)
  scheduler._tick(1)
  assert.equal(targets[1].hitPoints, 96)
})

function towerArena() {
  const a = arena()
  const building = a.unit
  Object.assign(building, { family: F.building, isBuilt: true, range: 5, projectile: 'Arrow', attackIntervalId: null })
  building.startAttackInterval = Building.prototype.startAttackInterval.bind(building)
  building.stopAttackInterval = Building.prototype.stopAttackInterval.bind(building)
  building.updateHitPoints = () => {}
  const combat = new BuildingCombat(building)
  return { ...a, building, combat }
}

test('towers keep a valid target under fire and cannot accelerate shots by switching targets', () => {
  const { combat, targets, scheduler, shots } = towerArena()
  combat.attackAction(targets[0])
  assert.equal(shots.length, 1)
  scheduler._tick(400)
  combat.isAttacked(targets[1])
  assert.equal(combat.target, targets[0])
  assert.equal(shots.length, 1)
  combat.attackAction(targets[1])
  scheduler._tick(599)
  assert.equal(shots.length, 1)
  scheduler._tick(1)
  assert.equal(shots.length, 2)
  assert.equal(shots[1].target, targets[1])
  targets[1].die()
  scheduler._tick(400)
  combat.detect(targets[0])
  scheduler._tick(600)
  assert.equal(shots.length, 3)
  assert.equal(shots[2].target, targets[0])
})

test('a rejected immediate tower attack leaves no running attack timer', () => {
  const { combat, building, targets, scheduler, shots } = towerArena()
  targets[0].die()
  combat.attackAction(targets[0])
  assert.equal(shots.length, 0)
  assert.equal(building.attackIntervalId, null)
  assert.equal(scheduler._tasks.size, 0)
})
