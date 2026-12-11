// Real scheduler, map bucket hooks, proximity subscriptions and spatial query;
// rendering/path execution are replaced with observable movement commands.
const path = require('node:path')
const load = require('./load-ts.cjs')
const app = file => path.join(__dirname, '../../app', file)
const constants = {
  BUCKET_SIZE: 8,
  FAMILY_TYPES: { animal: 'animal', unit: 'unit', cell: 'cell' },
  UNIT_TYPES: { villager: 'Villager' },
}
const { ActionScheduler } = load(app('lib/ActionScheduler.ts'))
const { AnimalProximity } = load(app('services/AnimalProximity.ts'), { '../constants': constants })
const { findInstancesInSight } = load(app('lib/grid/visibility.ts'), {
  '../../constants': constants,
  '../../services/FogOfWar': {},
})
const { getCellsAroundPoint } = load(app('lib/grid/cells.ts'))
const { instancesDistance } = load(app('lib/maths.ts'), { '../constants': constants })
const behaviorMocks = {
  '../../constants': constants,
  '../../lib': {
    getCellsAroundPoint,
    instancesDistance,
    findInstancesInSight(animal, predicate) {
      animal.context.searches++
      return findInstancesInSight(animal, predicate)
    },
  },
}
const { AnimalBehavior } = load(app('classes/animal/AnimalBehavior.ts'), behaviorMocks)
const { AnimalBehavior: ReferenceBehavior } = load(
  path.join(__dirname, '../fixtures/animal-behavior-reference.ts'),
  behaviorMocks
)
const mocks = Object.fromEntries(
  [
    './MapGeneration',
    './MapResources',
    './MapTerrain',
    './MapFog',
    '../../lib/random',
    '../../lib/graphics/chunkCulling',
    '../../lib/ChildLabelIndex',
    './TerrainChunkManager',
  ].map(key => [key, {}])
)
const { default: GameMap } = load(app('classes/map/index.ts'), {
  ...mocks,
  'pixi.js': { Container: class {} },
  '../../constants': constants,
  '../../services/AnimalProximity': { AnimalProximity },
})
const { RuntimeCell } = load(app('classes/cell/RuntimeCell.ts'), {
  '../../lib': { updateInstanceRenderVisibility() {} },
  '../../constants': constants,
  './CellFog': {},
})

function world({ elapsedMs = 0, walkDelay = 5000, Behavior = AnimalBehavior } = {}) {
  const context = { paused: false, searches: 0, randomCalls: 0 }
  const scheduler = new ActionScheduler({ ticker: { add() {}, remove() {} } }, () => context.paused)
  scheduler.elapsedMs = elapsedMs
  const map = Object.assign(Object.create(GameMap.prototype), {
    instanceBuckets: null,
    animalProximity: new AnimalProximity(),
    context,
    randomRange: () => {
      context.randomCalls++
      return walkDelay
    },
    randomItem: cells => cells[0],
  })
  context.map = map
  context.scheduler = scheduler
  map.grid = Array.from({ length: 64 }, (_, i) =>
    Array.from({ length: 64 }, (_, j) => new RuntimeCell({ context, i, j, x: i, y: j, z: 0, zIndex: 0, type: 'Grass' }))
  )
  const calls = []
  const addAnimal = (options = {}) => {
    const animal = {
      family: 'animal',
      type: 'Gazelle',
      i: 5,
      j: 5,
      sight: 4,
      path: [],
      dest: null,
      ambientMovement: true,
      isFleeing: false,
      context,
      ...options,
      runaway(target) {
        calls.push(['flee', target.label, scheduler.elapsedMs])
        if (this.blocked) this.stop()
        else {
          this.isFleeing = true
          this.path = [{ i: this.i + 1, j: this.j }]
        }
      },
      sendTo(cell) {
        calls.push(['walk', cell.i, cell.j, scheduler.elapsedMs])
        this.path = [cell]
        this.dest = cell
      },
      stop() {
        this.isFleeing = false
        this.path = []
        this.dest = null
        this.animalBehavior.onStateChanged?.()
      },
    }
    animal.animalBehavior = new Behavior(animal)
    map.addToInstanceBucket(animal)
    animal.animalBehavior.start()
    return animal
  }
  const addVillager = (i, j, label = 'villager') => {
    const unit = { family: 'unit', type: 'Villager', i, j, label }
    map.addToInstanceBucket(unit)
    return unit
  }
  const move = (entity, i, j) => {
    const oldI = entity.i,
      oldJ = entity.j
    entity.i = i
    entity.j = j
    map.updateInstanceBucket(entity, oldI, oldJ)
  }
  const advance = (ms, frame = 25) => {
    while (ms > 0) {
      const delta = Math.min(ms, frame)
      scheduler._tick(delta)
      ms -= delta
    }
  }
  return { context, map, scheduler, calls, addAnimal, addVillager, move, advance }
}
module.exports = { world, AnimalProximity, ReferenceBehavior }
