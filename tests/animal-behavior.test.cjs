const assert = require('node:assert/strict')
const test = require('node:test')
const { world, ReferenceBehavior } = require('./helpers/animal-world.cjs')

test('scripted hunting and walking retain the reference command trace and reaction phase', () => {
  function run(Behavior) {
    const w = world({ Behavior, elapsedMs: 125, walkDelay: 4123 })
    const animal = w.addAnimal()
    const first = w.addVillager(20, 20, 'first')
    const second = w.addVillager(25, 25, 'second')
    for (let frame = 0; frame < 600; frame++) {
      if (frame === 11) w.move(first, 8, 5)
      if (frame === 12) w.move(second, 6, 5)
      if (frame === 27) animal.stop()
      if (frame === 29) w.move(second, 9, 5)
      if (frame === 45) {
        w.move(first, 20, 20)
        w.map.removeFromInstanceBucket(second)
        animal.stop()
      }
      if (frame === 180 || frame === 380) animal.stop()
      if (frame === 240) w.map.addToInstanceBucket(second)
      if (frame === 255) w.move(animal, 15, 5)
      if (frame === 260) animal.stop()
      w.advance(25)
    }
    return { calls: w.calls, randomCalls: w.context.randomCalls, searches: w.context.searches }
  }
  const before = run(ReferenceBehavior),
    after = run()
  assert.deepEqual(after.calls, before.calls)
  assert.equal(after.randomCalls, before.randomCalls)
  assert.ok(after.searches < before.searches / 5)
})

test('idle animals do not poll and still walk at the original 250 ms boundary', () => {
  const w = world({ walkDelay: 4123 })
  w.addAnimal()
  w.advance(250)
  assert.equal(w.context.searches, 1)
  w.advance(3999, 1)
  assert.equal(w.context.searches, 1)
  assert.deepEqual(w.calls, [])
  w.advance(1)
  assert.equal(w.calls[0][0], 'walk')
  assert.equal(w.calls[0][3], 4250)
  assert.equal(w.context.searches, 1, 'walking timer reuses unchanged proximity')
})

test('a burst of local moves is coalesced and uses the nearest villager at reaction time', () => {
  const w = world()
  w.addAnimal()
  w.advance(300)
  const first = w.addVillager(12, 5, 'first')
  const second = w.addVillager(6, 5, 'second')
  w.move(first, 9, 5)
  w.move(first, 8, 5)
  w.move(second, 9, 5)
  w.advance(199)
  assert.deepEqual(w.calls, [])
  w.advance(1)
  assert.deepEqual(w.calls, [['flee', 'first', 500]])
  assert.equal(w.context.searches, 2)
})

test('entering and leaving before the next reaction does not cause a stale flee', () => {
  const w = world()
  w.addAnimal()
  w.advance(250)
  const villager = w.addVillager(6, 5)
  w.move(villager, 30, 30)
  w.advance(250)
  assert.deepEqual(w.calls, [])
  assert.equal(w.context.searches, 2)
})

test('the animal moving into range of a stationary villager wakes detection', () => {
  const w = world()
  const animal = w.addAnimal()
  w.addVillager(15, 5)
  w.advance(250)
  w.move(animal, 12, 5)
  w.advance(250)
  assert.deepEqual(w.calls, [['flee', 'villager', 500]])
  animal.stop()
  w.move(animal, 30, 30)
  w.advance(250)
  w.addVillager(31, 30, 'new-neighbor')
  w.advance(250)
  assert.deepEqual(w.calls.at(-1), ['flee', 'new-neighbor', 1000])
})

test('leaving range, death and boarding invalidate the cached threat; unloading wakes it', () => {
  for (const reason of ['leave', 'death', 'board']) {
    const w = world()
    const animal = w.addAnimal()
    const villager = w.addVillager(6, 5)
    w.advance(250)
    assert.equal(w.calls.length, 1)
    if (reason === 'leave') w.move(villager, 30, 30)
    else {
      if (reason === 'death') villager.isDead = true
      else villager.loadedInTransport = {}
      w.map.removeFromInstanceBucket(villager)
    }
    animal.stop()
    w.advance(4750)
    assert.equal(w.calls.filter(call => call[0] === 'flee').length, 1, reason)
    assert.equal(w.calls.at(-1)[0], 'walk', reason)
    if (reason === 'board') {
      villager.loadedInTransport = null
      w.map.addToInstanceBucket(villager)
      w.advance(250)
      assert.equal(w.calls.at(-1)[0], 'flee')
    }
  }
})

test('finishing a flee rechecks a stationary threat on the next original boundary', () => {
  const w = world()
  const animal = w.addAnimal()
  w.addVillager(6, 5)
  w.advance(260)
  animal.stop()
  w.advance(239)
  assert.equal(w.calls.length, 1)
  w.advance(1)
  assert.deepEqual(w.calls.at(-1), ['flee', 'villager', 500])
})

test('a blocked flee sleeps until a nearby cell is freed', () => {
  const w = world()
  const animal = w.addAnimal({ blocked: true })
  w.addVillager(6, 5)
  const cell = w.map.grid[5][6]
  cell.solid = true
  w.advance(250)
  assert.equal(animal.animalBehavior.waitingForSpace, true)
  w.advance(2000)
  assert.equal(w.calls.length, 1, 'failed escape must not create periodic retries')
  animal.blocked = false
  cell.solid = false
  w.advance(250)
  assert.deepEqual(w.calls.at(-1), ['flee', 'villager', 2500])
  assert.equal(w.context.searches, 1, 'freeing space does not require another proximity search')
})

test('a due walk waits for movement to finish and resumes without polling', () => {
  const w = world()
  const animal = w.addAnimal({ path: [{ i: 6, j: 5 }] })
  w.advance(6000)
  assert.deepEqual(w.calls, [])
  assert.equal(w.context.searches, 1)
  assert.equal(w.scheduler._tasks.size, 0)
  animal.stop()
  w.advance(250)
  assert.equal(w.calls[0][0], 'walk')
})

test('a blocked escape also wakes when a detour outside sight becomes possible', () => {
  const w = world()
  const animal = w.addAnimal({ blocked: true })
  w.addVillager(6, 5)
  const detour = w.map.grid[17][5]
  detour.solid = true
  w.advance(250)
  animal.blocked = false
  detour.solid = false
  w.advance(250)
  assert.deepEqual(w.calls.at(-1), ['flee', 'villager', 500])
  assert.equal(animal.animalBehavior.waitingForSpace, false)
})

test('pause and scaled game time preserve delays; saved phase and walk deadline survive loading', () => {
  const w = world({ elapsedMs: 125 })
  const animal = w.addAnimal()
  w.advance(1000)
  w.context.paused = true
  w.advance(10000)
  assert.equal(w.scheduler.elapsedMs, 1125)
  assert.deepEqual(w.calls, [])
  const restored = world({ elapsedMs: w.scheduler.elapsedMs })
  restored.addAnimal({ ambientWalkAt: animal.ambientWalkAt, ambientCheckOriginMs: animal.ambientCheckOriginMs })
  assert.equal(restored.context.randomCalls, 0, 'loading must not reroll the next walk')
  restored.advance(3999, 50)
  assert.deepEqual(restored.calls, [])
  restored.advance(1)
  assert.equal(restored.calls[0][3], 5125)
})

test('death, destruction and map teardown cancel all subscriptions and wakeups', () => {
  for (const reason of ['death', 'clear', 'map']) {
    const w = world()
    const animal = w.addAnimal()
    w.addVillager(6, 5)
    if (reason === 'map') w.map.animalProximity.destroy()
    else {
      animal[reason === 'death' ? 'isDead' : 'isDestroyed'] = true
      animal.animalBehavior.stop()
    }
    w.advance(10000)
    assert.deepEqual(w.calls, [])
    assert.equal(w.scheduler._tasks.size, 0)
    assert.equal(w.map.animalProximity.subscriptions.size, 0)
  }
})

test('remote movement and non-villagers do not wake proximity searches', () => {
  const w = world()
  w.addAnimal()
  w.advance(250)
  const villager = w.addVillager(50, 50)
  for (let n = 0; n < 100; n++) w.move(villager, 50 + (n % 2), 50)
  w.map.addToInstanceBucket({ family: 'unit', type: 'Clubman', i: 6, j: 5 })
  w.advance(1000)
  assert.equal(w.context.searches, 1)
  assert.deepEqual(w.calls, [])
})

test('equal-distance villagers preserve the spatial query tie order', () => {
  const w = world()
  w.addAnimal()
  w.addVillager(6, 5, 'first')
  w.addVillager(5, 6, 'second')
  w.advance(250)
  assert.deepEqual(w.calls, [['flee', 'first', 250]])
})

test('bucket neighbors outside sight do not wake the animal, including same-bucket moves', () => {
  const w = world()
  w.addAnimal({ visible: false })
  w.advance(250)
  const villager = w.addVillager(9, 9)
  w.move(villager, 8, 8)
  w.advance(250)
  assert.equal(w.context.searches, 1)
  w.move(villager, 8, 7)
  w.advance(250)
  assert.deepEqual(w.calls, [['flee', 'villager', 750]])
  // Both positions are in bucket (1, 0), so this checks the map's same-bucket hook.
  w.move(villager, 9, 7)
  w.advance(250)
  assert.equal(w.context.searches, 3)
})

test('editor and non-ambient animals do not register behavior', () => {
  const w = world()
  w.addAnimal({ ambientMovement: false })
  w.context.editor = {}
  w.addAnimal()
  assert.equal(w.scheduler._tasks.size, 0)
  assert.equal(w.map.animalProximity.subscriptions.size, 0)
})
