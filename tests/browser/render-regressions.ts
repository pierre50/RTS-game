import { Application, Assets, Container, Matrix, RenderTexture, Sprite } from 'pixi.js'
import { Cell } from '../../app/classes/cell'
import { TerrainTextureCache } from '../../app/classes/map/TerrainTextureCache'
import { ViewportFogRenderer } from '../../app/classes/map/ViewportFogRenderer'

const output = document.createElement('pre')
document.body.appendChild(output)
const report = (message: string) => {
  output.textContent += `${message}\n`
}
const assert = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}
const equalPixels = (a: Uint8ClampedArray, b: Uint8ClampedArray, label: string) => {
  assert(a.length === b.length, `${label}: dimensions differ`)
  let different = 0
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) different++
  assert(different === 0, `${label}: ${different} channels differ`)
}

async function run() {
  const app = new Application()
  await app.init({ width: 900, height: 600, antialias: false, resolution: 1, autoStart: false, preference: 'webgl' })
  document.body.appendChild(app.canvas)
  const config = await Assets.load('/assets/data/gameplay/cells.json')
  Assets.cache.set('config', { cells: config })
  for (const [id, url] of [
    ['terrain/grass', '/assets/terrain/grass/texture.json'],
    ['terrain/desert', '/assets/terrain/desert/texture.json'],
    ['relief-borders/desert', '/assets/border/relief-borders/desert/texture.json'],
    ['water-borders/desert', '/assets/border/water-borders/desert/texture.json'],
  ])
    Assets.cache.set(id, await Assets.load(url))

  const scene = new Container()
  scene.sortableChildren = true
  const map = { grid: [], randomItem: (values: unknown[]) => values[0] }
  for (let i = 0; i < 20; i++)
    for (let j = 0; j < 20; j++) {
      const cell = new Cell(
        { i, j, type: 'Grass', textureName: { sheet: 'terrain/grass', frame: (i + j) % 13 }, skipFog: true },
        { map } as never
      )
      cell.visible = true
      if ((i + j) % 5 === 0) cell.setReliefBorder(13 + (i % 12), 16)
      if ((i + j) % 9 === 0) cell.setDesertBorder('north')
      if ((i + j) % 13 === 0) cell.setWaterBorder('water-borders/desert', 0)
      scene.addChild(cell)
    }
  const bounds = Array.from({ length: 6 }, (_, index) => ({
    minX: -640 + (index % 3) * 426.5,
    minY: -64 + Math.floor(index / 3) * 352.5,
    width: 427,
    height: 353,
  }))
  const host = new Container() as Container & { registerRenderChunk: () => object }
  host.registerRenderChunk = () => ({})
  const cache = new TerrainTextureCache(host, app.renderer, 1024 * 1024)
  assert(cache.initialize(scene, bounds), 'terrain scene unexpectedly fell back to the legacy baker')
  const expected = bounds.map(area => {
    const rt = RenderTexture.create({ width: area.width, height: area.height })
    app.renderer.render({
      container: scene,
      target: rt,
      transform: new Matrix().translate(-area.minX, -area.minY),
      clear: true,
    })
    const pixels = app.renderer.extract.pixels(rt).pixels.slice()
    rt.destroy(true)
    return pixels
  })
  scene.destroy({ children: true, texture: false, textureSource: false })
  for (const index of [0, 1, 2, 3, 4, 5, 0, 4, 1]) {
    const area = bounds[index]
    cache.update(
      {
        visibleLeft: area.minX + 2,
        visibleTop: area.minY + 2,
        visibleWidth: area.width - 4,
        visibleHeight: area.height - 4,
      },
      0
    )
    const texture = (host.children[index] as Sprite).texture
    equalPixels(expected[index], app.renderer.extract.pixels(texture).pixels, `terrain tile ${index}`)
  }
  report(
    'PASS terrain: 9 pixel-identical comparisons, including relief, borders, fractional tile origins and cache eviction/recreation'
  )
  cache.destroy()
  assert(host.children.length === 0, 'terrain sprites were not released')
  report('PASS terrain resource cleanup')

  const createFog = (legacy: boolean) => {
    const root = new Container()
    const fogMap = {
      size: 12,
      grid: Array.from({ length: 13 }, (_, i) =>
        Array.from({ length: 13 }, (_, j) => ({ i, j, x: (i - j) * 32, y: (i + j) * 16 }))
      ),
      context: {
        app,
        player: {
          views: {
            isViewed: (i: number, j: number) => i + j < 18,
            isVisible: (i: number, j: number) => i > 2 && j < 7,
          },
        },
        performance: {
          measure: (_name: string, callback: () => unknown) => {
            const value = callback()
            // Reproduce the original nullish fallback for the idempotent phases.
            // The new renderer explicitly preserves the two erase passes.
            if (legacy && (_name.endsWith('.base') || _name.endsWith('.drawCells'))) callback()
            return value
          },
          record: () => {},
        },
      },
      addChild: root.addChild.bind(root),
    }
    const fog = new ViewportFogRenderer(fogMap as never)
    fog.initialize()
    return fog
  }
  const before = createFog(true),
    after = createFog(false)
  for (const left of [-320, -127.3, 0, 64]) {
    const viewport = { visibleLeft: left, visibleTop: -32, visibleWidth: 640, visibleHeight: 480 }
    before.update(viewport, true)
    after.update(viewport, true)
    for (const key of ['darknessTexture', 'fogTexture'] as const)
      equalPixels(
        app.renderer.extract.pixels(before[key]!).pixels,
        app.renderer.extract.pixels(after[key]!).pixels,
        `${key} at ${left}`
      )
  }
  before.destroy()
  after.destroy()
  report('PASS fog: 8 pixel-identical mask comparisons')
  report('ALL RENDER REGRESSIONS PASSED')
  document.title = 'PASS — rendering regressions'
}
run().catch(error => {
  report(`FAIL ${error.stack || error}`)
  document.title = 'FAIL — rendering regressions'
})
