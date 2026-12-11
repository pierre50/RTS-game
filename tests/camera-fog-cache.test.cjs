const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { Container, Texture } = require('pixi.js')
const load = require('./helpers/load-ts.cjs')
const app = file => path.join(__dirname, '../app', file)
const constants = { CELL_WIDTH: 64, CELL_HEIGHT: 32 }

test('camera phases preserve ordered coverage across subpixel pans, zoom-sized viewports, edges and grid replacement', () => {
  const { CameraController } = load(app('controllers/CameraController.ts'), {
    '../constants': constants,
    '../lib': {},
    '../lib/settings': { getCameraZoom: () => 1 },
  })
  const map = { size: 60, grid: Array.from({ length: 61 }, (_, i) => Array.from({ length: 61 }, (_, j) => ({ i, j }))) }
  const camera = new CameraController({ map, app: { screen: { width: 640, height: 480 } } })
  let seed = 92
  const random = max => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max
  const expected = viewport => {
    const cells = new Set()
    for (
      let x = Math.floor(viewport.visibleLeft - 64);
      x <= Math.floor(viewport.visibleLeft + viewport.visibleWidth + 64);
      x += 32
    )
      for (
        let y = Math.floor(viewport.visibleTop - 64);
        y <= Math.floor(viewport.visibleTop + viewport.visibleHeight + 64);
        y += 16
      ) {
        const i = Math.min(60, Math.max(0, Math.round(x / 64 + y / 32)))
        const j = Math.min(60, Math.max(0, Math.round(y / 32 - x / 64)))
        if (map.grid[i]?.[j]) cells.add(map.grid[i][j])
      }
    return [...cells]
  }
  for (let trial = 0; trial < 1200; trial++) {
    const viewport = {
      visibleLeft: random(50000) / 10 - 2500,
      visibleTop: random(35000) / 10 - 500,
      visibleWidth: 200 + random(17000) / 10,
      visibleHeight: 200 + random(9000) / 10,
    }
    assert.deepEqual([...camera.getCoveredCells(map, viewport)], expected(viewport))
  }
  const viewport = { visibleLeft: 0, visibleTop: 500, visibleWidth: 640, visibleHeight: 480 }
  const before = camera.getCoveredCells(map, viewport)
  viewport.visibleLeft = 1
  assert.equal(
    camera.getCoveredCells(map, viewport),
    before,
    'reuse the list when movement does not change sampled cells'
  )
  const cell = before.values().next().value
  map.grid[cell.i][cell.j] = undefined
  assert.deepEqual([...camera.getCoveredCells(map, viewport)], expected(viewport))
  map.grid[cell.i][cell.j] = { i: cell.i, j: cell.j }
  assert.deepEqual([...camera.getCoveredCells(map, viewport)], expected(viewport))
})

test('fog keeps textures and skips unchanged masks, but refreshes visibility, resize and compositing changes', () => {
  const maths = load(app('lib/maths.ts'), { '../constants': constants })
  const { ViewportFogRenderer } = load(app('classes/map/ViewportFogRenderer.ts'), {
    '../../constants': constants,
    '../../lib': maths,
    '../cell/CellFog': { getFogPatternTexture: () => Texture.WHITE },
  })
  const root = new Container()
  let visibleLimit = 8,
    calls = 0
  const map = {
    size: 20,
    grid: Array.from({ length: 21 }, (_, i) =>
      Array.from({ length: 21 }, (_, j) => ({ x: (i - j) * 32, y: (i + j) * 16 }))
    ),
    addChild: root.addChild.bind(root),
    context: {
      app: { renderer: { render: () => calls++ } },
      player: { views: { isViewed: () => true, isVisible: (i, j) => i + j < visibleLimit } },
      performance: { measure: (_name, callback) => callback(), record: () => {} },
    },
  }
  const fog = new ViewportFogRenderer(map)
  fog.initialize()
  const viewport = { visibleLeft: -320, visibleTop: 0, visibleWidth: 640, visibleHeight: 480 }
  const refresh = () => {
    fog.invalidate()
    fog.lastRedrawAt = -Infinity
    fog.update(viewport)
  }
  fog.update(viewport, true)
  const originalTexture = fog.fogTexture
  assert.equal(calls, 6)
  calls = 0
  for (let frame = 0; frame < 20; frame++) {
    viewport.visibleLeft = frame % 2 ? -312 : -320
    refresh()
  }
  assert.equal(fog.fogTexture, originalTexture)
  assert.equal(calls, 0, 'unchanged masks need no GPU passes')
  visibleLimit++
  refresh()
  assert.equal(calls, 3, 'only the visibility mask changed')
  calls = 0
  map.context.performance = null
  refresh()
  assert.equal(calls, 4, 'both masks are recomposited with the original unmonitored coverage')
  viewport.visibleWidth = 1600
  fog.update(viewport, true)
  assert.notEqual(fog.fogTexture, originalTexture)
  assert.equal(originalTexture.destroyed, true)
  fog.destroy()
  root.destroy({ children: true })
})
