const assert = require('node:assert/strict')
const test = require('node:test')
const { world, lib, A, W, F } = require('./helpers/unit-world.cjs')

function construction(type = 'Granary', { previousWork = true, workerI = 9 } = {}) {
  const w = world()
  const building = w.entity(10, 10, { family: F.building, type, isBuilt: false })
  const tree = w.entity(2, 2, { type: 'Tree' })
  const worker = w.unit(workerI, 10, { work: W.builder })
  if (previousWork) worker.sendToTree(tree, true)
  worker.sendToBuilding(building, false, true)
  return { ...w, building, tree, worker }
}

function finish({ building, worker }) {
  building.isBuilt = true
  worker.affectNewDest()
}

function blockApproaches(w, target) {
  for (const cell of lib.getCellsAroundPoint(target.i, target.j, w.map.grid, 1)) cell.solid = true
}

test('granary completion replaces remembered woodcutting with berries around the building', () => {
  for (const phase of ['moving', 'arriving', 'working']) {
    const w = construction('Granary', { workerI: phase === 'moving' ? 0 : 9 })
    // Inside the building's search radius, outside the builder's own sight.
    const berries = w.entity(16, 10)
    assert.ok(w.worker.previousTargetMemory)
    w.worker.sendTo = () => assert.fail('automatic work must bypass delayed public orders')
    w.building.isBuilt = true
    if (phase === 'moving') w.step(w.worker)
    else if (phase === 'arriving') w.worker.getAction(A.build)
    else w.worker.tick()

    assert.equal(w.worker.dest, berries, phase)
    assert.equal(w.worker.action, A.forageberry, phase)
    assert.equal(w.worker.work, W.forager, phase)
    assert.equal(w.worker.previousDest, null)
    assert.equal(w.worker.previousTargetMemory, null)
    assert.equal(w.worker.previousWork, null)
    w.arrive(w.worker)
    w.worker.tick()
    assert.equal(w.worker.loading, 1, 'the new job must actually gather food')
  }
})

test('nearby construction takes priority over every completed building job and old work', () => {
  for (const type of ['Granary', 'StoragePit', 'TownCenter', 'Farm', 'House']) {
    const w = construction(type)
    w.entity(11, 10)
    w.entity(11, 11, { type: 'Gold' })
    const house = w.entity(12, 12, { family: F.building, type: 'House', isBuilt: false })
    const previousMemory = w.worker.previousTargetMemory
    finish(w)
    assert.equal(w.worker.dest, house, type)
    assert.equal(w.worker.action, A.build, type)
    assert.equal(w.worker.work, W.builder, type)
    assert.equal(w.worker.previousTargetMemory, previousMemory, 'old work survives additional construction')
    w.arrive(w.worker)
    house.isBuilt = true
    w.worker.tick()
    assert.equal(w.worker.dest, w.tree, 'a house has no associated gathering job, so resume old work')
    assert.equal(w.worker.action, A.chopwood)
  }
})

test('explicit construction queue takes priority over nearby unqueued sites and berries', () => {
  const w = construction()
  w.entity(11, 10)
  w.entity(12, 12, { family: F.building, type: 'House', isBuilt: false })
  const queued = w.entity(18, 18, { family: F.building, type: 'House', isBuilt: false })
  w.worker.sendToBuildingQueue([w.building, queued])
  finish(w)
  assert.equal(w.worker.dest, queued)
  assert.equal(w.worker.action, A.build)
  assert.deepEqual(w.worker.buildQueue, [queued])
})

test('depots and farms start their associated work before returning to woodcutting', () => {
  for (const [type, resourceType, action, work] of [
    ['StoragePit', 'Gold', A.minegold, W.goldminer],
    ['StoragePit', 'Stone', A.minestone, W.stoneminer],
    ['StoragePit', 'Tree', A.chopwood, W.woodcutter],
    ['TownCenter', 'Berrybush', A.forageberry, W.forager],
    ['Farm', null, A.farm, W.farmer],
  ]) {
    const w = construction(type)
    const resource = resourceType ? w.entity(12, 10, { type: resourceType }) : w.building
    finish(w)
    assert.equal(w.worker.dest, resource, type)
    assert.equal(w.worker.action, action, type)
    assert.equal(w.worker.work, work, type)
    assert.equal(w.worker.previousTargetMemory, null)
  }
})

test('missing, depleted, distant or unreachable berries fall back to previous work', () => {
  for (const reason of ['missing', 'depleted', 'distant', 'unreachable']) {
    const w = construction()
    if (reason !== 'missing') {
      const berries = w.entity(reason === 'distant' ? 17 : 13, 10, { quantity: reason === 'depleted' ? 0 : 50 })
      if (reason === 'unreachable') blockApproaches(w, berries)
    }
    finish(w)
    assert.equal(w.worker.dest, w.tree, reason)
    assert.equal(w.worker.action, A.chopwood, reason)
    assert.equal(w.worker.work, W.woodcutter, reason)
  }
})

test('unreachable construction and damaged completed buildings do not prevent gathering', () => {
  const w = construction()
  const blockedSite = w.entity(13, 13, { family: F.building, type: 'House', isBuilt: false })
  blockApproaches(w, blockedSite)
  w.entity(9, 11, { family: F.building, type: 'House', isBuilt: true, hitPoints: 5 })
  w.entity(8, 11, { family: F.building, type: 'House', isBuilt: false, owner: { label: 'enemy' } })
  const blockedBerries = w.entity(13, 10)
  blockApproaches(w, blockedBerries)
  const berries = w.entity(10, 6)
  finish(w)
  assert.equal(w.worker.dest, berries)
  assert.equal(w.worker.action, A.forageberry)
})

test('an occupied farm falls back to previous work without displacing its farmer', () => {
  const w = construction('Farm')
  const farmer = w.unit(11, 10, { work: W.farmer })
  w.building.isUsedBy = farmer
  finish(w)
  assert.equal(w.worker.dest, w.tree)
  assert.equal(w.building.isUsedBy, farmer)
})

test('builders stop when there is no new job and no usable previous task', () => {
  for (const previousWork of [false, true]) {
    const w = construction('Granary', { previousWork })
    if (previousWork) w.removeTarget(w.tree)
    finish(w)
    assert.equal(w.worker.inactif, true)
    assert.equal(w.worker.dest, null)
    assert.equal(w.worker.action, null)
    assert.equal(w.worker.previousTargetMemory ?? null, null)
  }
})

test('an unavailable previous task does not prevent taking berries after construction', () => {
  const w = construction()
  w.removeTarget(w.tree)
  const berries = w.entity(12, 10)
  finish(w)
  assert.equal(w.worker.dest, berries)
  assert.equal(w.worker.action, A.forageberry)
})
