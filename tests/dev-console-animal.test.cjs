const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const loadTypeScript = require('./helpers/load-ts.cjs')

const mocks = {
  'pixi.js': {},
  '../../constants': {},
  '../../lib': {},
  '../constants': {},
  '../lib/settings': { SPEED_VALUES: [] },
}
const actions = loadTypeScript(path.join(__dirname, '../app/dev-console/actions/spawn.ts'), mocks)
const { createDevCommands } = loadTypeScript(path.join(__dirname, '../app/dev-console/createDevCommands.ts'), {
  ...mocks,
  './DevCommandActions': actions,
})

function fixture() {
  const grid = Array.from({ length: 3 }, (_, i) =>
    Array.from({ length: 3 }, (_, j) => ({ i, j, category: 'Land', solid: false, has: null }))
  )
  const created = []
  const commands = createDevCommands()
  let visibilityUpdates = 0
  const context = {
    commands,
    player: { population: 7 },
    map: {
      grid,
      gaia: {
        config: { animals: { Gazelle: {}, Lion: {} } },
        createAnimal(options) {
          created.push(options)
          grid[options.i][options.j].has = options
          grid[options.i][options.j].solid = true
          return options
        },
      },
    },
    controls: {
      getCellUnderCursor: () => grid[1][1],
      updateVisibleCells: () => visibilityUpdates++,
    },
  }
  return { commands, context, grid, created, visibilityUpdates: () => visibilityUpdates }
}

test('animal spawns the requested type and count near the cursor without occupying invalid cells', () => {
  const f = fixture()
  f.grid[1][1].has = { type: 'Tree' }
  f.grid[0][0].category = 'Water'
  f.grid[0][1].waterBorder = true
  f.grid[0][2].solid = true

  assert.deepEqual(f.commands.execute('animal gazelle 3', f.context), { ok: true, message: 'Spawned 3 Gazelle' })
  assert.deepEqual(f.created, [
    { i: 1, j: 0, type: 'Gazelle' },
    { i: 1, j: 2, type: 'Gazelle' },
    { i: 2, j: 0, type: 'Gazelle' },
  ])
  assert.equal(f.context.player.population, 7)
  assert.equal(f.visibilityUpdates(), 1)
})

test('animal defaults to one animal on the cursor cell', () => {
  const f = fixture()
  assert.deepEqual(f.commands.execute('animal Lion', f.context), { ok: true, message: 'Spawned 1 Lion' })
  assert.deepEqual(f.created, [{ i: 1, j: 1, type: 'Lion' }])
})

test('animal reports partial placement and failure when no free land remains', () => {
  const f = fixture()
  f.grid.flat().forEach(cell => {
    cell.solid = true
  })
  f.grid[1][1].solid = false
  assert.deepEqual(f.commands.execute('animal Lion 5', f.context), { ok: true, message: 'Spawned 1 Lion' })
  assert.deepEqual(f.commands.execute('animal Lion', f.context), {
    ok: false,
    message: 'No free land cell near cursor',
  })
  assert.equal(f.created.length, 1)
})

test('animal reports missing or unknown types and unavailable Gaia', () => {
  const f = fixture()
  assert.deepEqual(f.commands.execute('animal', f.context), { ok: false, message: 'Usage: animal <type> [count]' })
  assert.deepEqual(f.commands.execute('animal Dragon 2', f.context), { ok: false, message: 'Unknown animal: Dragon' })
  f.context.map.gaia = null
  assert.deepEqual(f.commands.execute('animal Lion', f.context), {
    ok: false,
    message: 'Animals are not available on this map',
  })
  assert.equal(f.created.length, 0)
})

test('animal types are discoverable through completion, list and help', () => {
  const f = fixture()
  assert.deepEqual(f.commands.complete('animal g', f.context), ['Gazelle'])
  assert.deepEqual(f.commands.complete('animal Gazelle ', f.context), [])
  assert.ok(f.commands.complete('list ', f.context).includes('animals'))
  assert.deepEqual(f.commands.execute('list animals', f.context), { ok: true, message: 'Gazelle  Lion' })
  assert.match(f.commands.execute('help animal', f.context).message, /animal <type> \[count\]/)
})
