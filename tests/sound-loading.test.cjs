const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')

const flush = () => new Promise(resolve => setImmediate(resolve))
const app = file => path.join(__dirname, '../app', file)

function loader(loadAsset) {
  return load(app('lib/loadSounds.ts'), {
    'pixi.js': { Assets: { load: loadAsset } },
    '@pixi/sound': { sound: { useLegacy: false } },
  }).loadSounds
}

test('sound startup bounds concurrent decodes and continues after one asset fails', async () => {
  const pending = new Map()
  const started = []
  const progress = []
  const ids = ['one', 'two', 'broken', 'four', 'five', 'six']
  const loadSounds = loader(id => {
    started.push(id)
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
  })
  const result = loadSounds(ids, (done, total) => progress.push([done, total]))
  assert.deepEqual(started, ids.slice(0, 4))
  pending.get('one').resolve()
  await flush()
  assert.deepEqual(started, ids.slice(0, 5))
  pending.get('broken').reject(new Error('Invalid audio'))
  await flush()
  assert.deepEqual(started, ids)
  for (const id of ['two', 'four', 'five', 'six']) pending.get(id).resolve()
  await result
  assert.deepEqual(
    progress,
    Array.from({ length: 7 }, (_, index) => [index, 6])
  )
})

test('stalled sounds release startup after the deadline and late loads cannot restart the queue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = []
  const started = []
  const progress = []
  const loadSounds = loader(id => {
    started.push(id)
    return new Promise((resolve, reject) => pending.push({ resolve, reject }))
  })
  let finished = false
  const result = loadSounds(['one', 'two', 'three', 'four', 'five'], done => progress.push(done)).then(() => {
    finished = true
  })
  t.mock.timers.tick(14_999)
  await flush()
  assert.equal(finished, false)
  t.mock.timers.tick(1)
  await result
  assert.equal(finished, true)
  pending[0].reject(new Error('Late failure'))
  for (const entry of pending.slice(1)) entry.resolve()
  await flush()
  assert.deepEqual(started, ['one', 'two', 'three', 'four'])
  assert.deepEqual(progress, [0])
})

test('successful loading clears the startup timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const warn = t.mock.method(console, 'warn', () => {})
  await loader(async () => {})(['one'], () => {})
  t.mock.timers.tick(15_000)
  assert.equal(warn.mock.callCount(), 0)
})

test('missing and undecoded sounds are skipped while ready sounds can play', t => {
  const previous = global.document
  global.document = { visibilityState: 'visible', hasFocus: () => true }
  t.after(() => {
    global.document = previous
  })
  const calls = []
  let ready = false
  const { playSoundCue } = load(app('lib/sound.ts'), {
    '@pixi/sound': {
      sound: {
        exists: id => id !== 'missing',
        find: () => ({ isLoaded: ready }),
        play: id => calls.push(id),
      },
    },
  })
  assert.equal(playSoundCue('missing'), null)
  assert.equal(playSoundCue('pending'), null)
  ready = true
  assert.equal(playSoundCue('pending'), 'pending')
  assert.deepEqual(calls, ['pending'])
})
