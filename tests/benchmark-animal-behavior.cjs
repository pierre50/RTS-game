// Run with: node tests/benchmark-animal-behavior.cjs
// Includes spatial notifications, searches and scheduler work, not rendering or
// path execution. Each run simulates 10 seconds with 300 animals / 200 villagers.
const { performance } = require('node:perf_hooks')
const { world, ReferenceBehavior } = require('./helpers/animal-world.cjs')

function run(scenario, Behavior) {
  const w = world({ Behavior })
  for (let i = 0; i < 300; i++) w.addAnimal({ i: 2 + (i % 20), j: 2 + Math.floor(i / 20) })
  const villagers =
    scenario === 'idle'
      ? []
      : Array.from({ length: 200 }, (_, i) =>
          w.addVillager(
            scenario === 'remote' ? 45 + (i % 10) : 2 + (i % 20),
            scenario === 'remote' ? 40 + Math.floor(i / 10) : 2 + Math.floor(i / 20),
            `villager-${i}`
          )
        )
  w.advance(250)
  w.context.searches = 0
  const started = performance.now()
  for (let frame = 0; frame < 400; frame++) {
    if (frame % 20 === 0) {
      for (const villager of villagers) w.move(villager, villager.i + (frame % 40 === 0 ? 1 : -1), villager.j)
    }
    w.advance(25)
  }
  return { ms: performance.now() - started, searches: w.context.searches }
}

const rows = []
for (const scenario of ['idle', 'remote', 'nearby']) {
  run(scenario, ReferenceBehavior)
  run(scenario)
  const before = [],
    after = []
  for (let i = 0; i < 5; i++) {
    before.push(run(scenario, ReferenceBehavior))
    after.push(run(scenario))
  }
  before.sort((a, b) => a.ms - b.ms)
  after.sort((a, b) => a.ms - b.ms)
  rows.push({
    scenario,
    'before ms': before[2].ms.toFixed(2),
    'after ms': after[2].ms.toFixed(2),
    'before searches': before[2].searches,
    'after searches': after[2].searches,
  })
}
console.table(rows)
console.log('Local synthetic CPU measurements; not whole-game FPS or pathfinding measurements.')
