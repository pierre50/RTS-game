const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { PerformanceMonitor } = require('./helpers/load-ts.cjs')(
  path.join(__dirname, '../app/services/PerformanceMonitor.ts')
)

test('main render and frame intervals retain camera movement statistics and exclude offscreen passes', () => {
  const runner = () => ({
    items: new Set(),
    add(item) {
      this.items.add(item)
    },
    remove(item) {
      this.items.delete(item)
    },
  })
  const app = {
    stage: {},
    renderer: { runners: { prerender: runner(), postrender: runner() } },
    ticker: {
      FPS: 120,
      speed: 1,
      add(callback) {
        this.callback = callback
      },
      remove(callback) {
        assert.equal(callback, this.callback)
        this.callback = null
      },
    },
  }
  const camera = { x: 0, y: 0 }
  const monitor = new PerformanceMonitor(app, () => camera)
  monitor.setPhase('runtime')
  const draw = container => {
    monitor.prerender({ container })
    monitor.postrender({ container })
  }
  draw(app.stage)
  camera.x = 8
  app.ticker.callback({ elapsedMS: 8.3 })
  draw(app.stage)
  draw({}) // fog/terrain render textures must not change the main frame classification
  app.ticker.callback({ elapsedMS: 16.7 })
  draw(app.stage)
  for (let i = 0; i < 250; i++) app.ticker.callback({ elapsedMS: 8.3 })
  const snapshot = monitor.snapshot()
  assert.equal(snapshot.frames.samples, 240)
  assert.equal(snapshot.metrics['runtime.render.mainCPU.moving'].count, 1)
  assert.equal(snapshot.metrics['runtime.render.mainCPU.stationary'].count, 2)
  assert.equal(snapshot.metrics['runtime.frameInterval.moving'].count, 1)
  assert.equal(snapshot.metrics['runtime.frameInterval.moving'].averageMs, 16.7)
  monitor.reset()
  assert.deepEqual(monitor.snapshot().metrics, {})
  monitor.destroy()
  assert.equal(app.renderer.runners.prerender.items.size, 0)
  assert.equal(app.renderer.runners.postrender.items.size, 0)
})
