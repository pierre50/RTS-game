const assert = require('node:assert/strict')
const test = require('node:test')
const { world, load, app, constants } = require('./helpers/unit-world.cjs')
const { ActionScheduler } = load(app('lib/ActionScheduler.ts'))
const { BlockedMovement } = load(app('services/BlockedMovement.ts'))
const { RuntimeCell } = load(app('classes/cell/RuntimeCell.ts'), {
  '../../constants': constants,
  '../../lib': { updateInstanceRenderVisibility() {} },
  './CellFog': { CellFog: class {} },
})

function clock() {
  let paused = false
  const scheduler = new ActionScheduler({ ticker: { add() {}, remove() {} } }, () => paused)
  return {
    scheduler,
    tick: ms => scheduler._tick(ms),
    pause: value => {
      paused = value
    },
  }
}

function movingWorld() {
  const w = world()
  const time = clock()
  const movement = new BlockedMovement(() => time.scheduler)
  w.map.blockedMovement = movement
  // Use the real cell setter, so walking, removal and resource clearing wake waiters.
  w.map.grid = w.map.grid.map(row => row.map(cell => new RuntimeCell({ ...cell, context: { map: w.map } })))
  const createUnit = w.unit
  w.unit = (...args) => {
    const unit = createUnit(...args)
    unit.context.scheduler = time.scheduler
    unit.hasPath = () => unit.path.length > 0
    const stop = unit.stop
    const setPath = unit.setPath
    unit.stop = () => {
      movement.cancel(unit)
      stop()
    }
    unit.setPath = path => {
      movement.cancel(unit)
      setPath(path)
    }
    return unit
  }
  return { ...w, ...time, movement }
}

test('ten units follow one move order, including four initially trapped behind their neighbours', () => {
  const w = movingWorld()
  for (let j = 0; j <= 4; j++) {
    w.map.grid[4][j].solid = true
    w.map.grid[6][j].solid = true
  }
  w.map.grid[5][0].solid = true
  const positions = [
    [5, 1],
    [5, 2],
    [5, 3],
    [5, 4],
    [5, 5],
    [3, 7],
    [4, 7],
    [5, 7],
    [6, 7],
    [7, 7],
  ]
  const units = positions.map(([i, j]) => w.unit(i, j))
  const destinations = units.map((_, index) => w.map.grid[10 + index][12])
  units.forEach((unit, index) => unit.sendTo(destinations[index]))
  assert.equal(units.filter(unit => !unit.path.length).length, 4)
  units.slice(0, 4).forEach((unit, index) => {
    assert.equal(unit.dest, destinations[index])
    assert.equal(unit.inactif, false)
  })
  for (let frame = 0; frame < 500 && units.some(unit => unit.dest); frame++) {
    for (const unit of units) if (unit.path.length) w.step(unit)
    w.tick(50)
  }
  units.forEach((unit, index) => {
    assert.equal(unit.dest, null)
    assert.deepEqual([unit.i, unit.j], [destinations[index].i, destinations[index].j])
  })
  assert.equal(w.scheduler._tasks.size, 0)
})

test('a blockage encountered while walking retains the destination and resumes when cleared', () => {
  const w = movingWorld()
  for (let j = 0; j < 20; j++) {
    w.map.grid[4][j].solid = true
    w.map.grid[6][j].solid = true
  }
  const unit = w.unit(5, 2)
  const dest = w.map.grid[5][17]
  unit.sendTo(dest)
  w.step(unit)
  const next = unit.path.at(-1)
  w.map.grid[next.i][next.j].solid = true
  unit.moveToPath()
  assert.equal(unit.dest, dest)
  assert.equal(unit.path.length, 0)
  w.map.grid[next.i][next.j].solid = false
  assert.equal(unit.path.length, 0, 'freeing a cell must not run pathfinding synchronously')
  w.tick(250)
  assert.ok(unit.path.length)
  w.arrive(unit)
  assert.equal(unit.j, 17)
})

test('the fallback notices a passage opening far from both the unit and destination', () => {
  const w = movingWorld()
  for (let j = 0; j < 20; j++) {
    w.map.grid[4][j].solid = true
    w.map.grid[6][j].solid = true
  }
  w.map.grid[5][10].solid = true
  const unit = w.unit(5, 1)
  unit.sendTo(w.map.grid[5][18])
  w.map.grid[5][10].solid = false
  w.tick(500)
  assert.equal(unit.path.length, 0)
  w.tick(500)
  assert.ok(unit.path.length)
  w.arrive(unit)
  assert.equal(unit.j, 18)
})

test('a new order and a stop cancel queued wake-ups for the old destination', () => {
  const w = movingWorld()
  const unit = w.unit(5, 5)
  const neighbours = []
  for (let i = 4; i <= 6; i++)
    for (let j = 4; j <= 6; j++) {
      if (i !== 5 || j !== 5) {
        w.map.grid[i][j].solid = true
        neighbours.push(w.map.grid[i][j])
      }
    }
  unit.sendTo(w.map.grid[12][12])
  unit.sendTo(w.map.grid[2][2])
  neighbours.forEach(cell => {
    cell.solid = false
  })
  w.tick(250)
  assert.equal(unit.dest, w.map.grid[2][2])
  w.arrive(unit)
  assert.deepEqual([unit.i, unit.j], [2, 2])

  neighbours.forEach(cell => {
    cell.solid = true
  })
  w.moveTarget(unit, 5, 5)
  unit.currentCell = w.map.grid[5][5]
  unit.sendTo(w.map.grid[12][12])
  neighbours.forEach(cell => {
    cell.solid = false
  })
  unit.stop()
  w.tick(10000)
  assert.equal(unit.dest, null)
  assert.equal(unit.path.length, 0)
  assert.equal(w.scheduler._tasks.size, 0)
})

test('many local events are deduplicated and retries remain bounded even after a long frame', () => {
  const time = clock()
  const movement = new BlockedMovement(() => time.scheduler)
  const attempts = []
  const units = Array.from({ length: 20 }, (_, id) => ({ i: 5, j: 5, dest: { i: 12, j: 12 }, path: [], id }))
  units.forEach(unit =>
    movement.wait(unit, () => {
      attempts.push(unit.id)
      movement.cancel(unit)
    })
  )
  for (let event = 0; event < 100; event++) movement.spaceAvailable(5, 6)
  assert.deepEqual(attempts, [])
  time.tick(10000)
  assert.ok(attempts.length > 0 && attempts.length <= 4)
  for (let frame = 0; frame < 30 && attempts.length < units.length; frame++) time.tick(50)
  assert.equal(attempts.length, 20)
  assert.equal(new Set(attempts).size, 20)
  assert.equal(time.scheduler._tasks.size, 0)
})

test('per-unit cooldown, slow backoff, pause and map destruction control retries', () => {
  const time = clock()
  const movement = new BlockedMovement(() => time.scheduler)
  const unit = { i: 5, j: 5, dest: { i: 12, j: 12 }, path: [] }
  let attempts = 0
  movement.wait(unit, () => {
    attempts++
  })
  movement.spaceAvailable(5, 6)
  time.pause(true)
  time.tick(10000)
  assert.equal(attempts, 0)
  time.pause(false)
  time.tick(250)
  assert.equal(attempts, 1)
  for (let frame = 0; frame < 4; frame++) {
    movement.spaceAvailable(5, 6)
    time.tick(50)
  }
  assert.equal(attempts, 1)
  time.tick(50)
  assert.equal(attempts, 2)
  time.tick(3999)
  assert.equal(attempts, 2)
  time.tick(250)
  assert.equal(attempts, 3)
  movement.destroy()
  movement.spaceAvailable(5, 6)
  time.tick(10000)
  assert.equal(attempts, 3)
  assert.equal(time.scheduler._tasks.size, 0)
})

test('dead, destroyed and transported units cannot resume a pending move', () => {
  for (const status of [{ isDead: true }, { isDestroyed: true }, { loadedInTransport: {} }]) {
    const time = clock()
    const movement = new BlockedMovement(() => time.scheduler)
    const unit = { i: 5, j: 5, dest: { i: 12, j: 12 }, path: [] }
    let attempts = 0
    movement.wait(unit, () => {
      attempts++
    })
    Object.assign(unit, status)
    time.tick(1000)
    assert.equal(attempts, 0)
    assert.equal(time.scheduler._tasks.size, 0)
  }
})

test('ordering a unit to its current cell does not register an endless retry', () => {
  const w = movingWorld()
  const unit = w.unit(5, 5)
  unit.sendTo(w.map.grid[5][5])
  w.tick(10000)
  // The existing arrival-cell selection may choose an adjacent cell; either way it must finish.
  if (unit.path.length) w.arrive(unit)
  assert.equal(unit.dest, null)
  assert.equal(w.scheduler._tasks.size, 0)
})
