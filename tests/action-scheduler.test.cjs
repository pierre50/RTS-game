const assert = require('node:assert/strict')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const { ActionScheduler } = load(require('node:path').join(__dirname, '../app/lib/ActionScheduler.ts'))

function scheduler() {
  let paused = false
  const instance = new ActionScheduler({ ticker: { add() {}, remove() {} } }, () => paused)
  return {
    instance,
    pause: value => {
      paused = value
    },
  }
}

test('a timer created inside a callback starts at its creation time', () => {
  const { instance: s } = scheduler()
  const calls = []
  s.addOneShot(() => s.addOneShot(() => calls.push(s.elapsedMs), 100), 100)
  s._tick(100)
  assert.deepEqual(calls, [])
  s._tick(99)
  assert.deepEqual(calls, [])
  s._tick(1)
  assert.deepEqual(calls, [200])
  assert.equal(s._tasks.size, 0)
})

test('new repeating tasks do not catch up time before their creation', () => {
  const { instance: s } = scheduler()
  let calls = 0
  s.addOneShot(() => s.add(() => calls++, 20), 100)
  s._tick(100)
  assert.equal(calls, 0)
  s._tick(60)
  assert.equal(calls, 3)
})

test('a repeating timer can resume with a partial delay before its normal cadence', () => {
  const { instance: s } = scheduler()
  const calls = []
  s.add(() => calls.push(s.elapsedMs), 1000, 'resumed', 250)
  s._tick(249)
  assert.deepEqual(calls, [])
  s._tick(1)
  assert.deepEqual(calls, [250])
  s._tick(999)
  assert.deepEqual(calls, [250])
  s._tick(1)
  assert.deepEqual(calls, [250, 1250])
})

test('pause, cancellation and self-replacement preserve pending delays', () => {
  const { instance: s, pause } = scheduler()
  const calls = []
  const cancelled = s.addOneShot(() => calls.push('cancelled'), 20)
  s.remove(cancelled)
  const parent = s.add(() => {
    calls.push('parent')
    s.remove(parent)
    s.addOneShot(() => calls.push('child'), 50)
  }, 20)
  pause(true)
  s._tick(100)
  assert.equal(s.elapsedMs, 0)
  pause(false)
  s._tick(100)
  assert.deepEqual(calls, ['parent'])
  s._tick(49)
  assert.deepEqual(calls, ['parent'])
  s._tick(1)
  assert.deepEqual(calls, ['parent', 'child'])
})
