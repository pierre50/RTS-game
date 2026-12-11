import { Application, Assets, Container, Matrix, RenderTexture, Sprite } from 'pixi.js'
import { Cell, GenerationCell } from '../../app/classes/cell'
import GameMap from '../../app/classes/map'
import { RuntimeCell } from '../../app/classes/cell/RuntimeCell'
import { LABEL_TYPES } from '../../app/constants'
import { TerrainTextureCache } from '../../app/classes/map/TerrainTextureCache'
import { ViewportFogRenderer } from '../../app/classes/map/ViewportFogRenderer'
import { ReferenceViewportFogRenderer } from '../fixtures/viewport-fog-reference'

const output = document.createElement('pre')
document.body.appendChild(output)
const report = (message: string) => {
  output.textContent += `${message}\n`
}
const assert = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}
const equalPixels = (a: Uint8ClampedArray, b: Uint8ClampedArray, label: string, tolerance = 0) => {
  assert(a.length === b.length, `${label}: dimensions differ`)
  let different = 0
  let maxDelta = 0
  let sumDelta = 0
  for (let index = 0; index < a.length; index++)
    if (a[index] !== b[index]) {
      different++
      const delta = Math.abs(a[index] - b[index])
      maxDelta = Math.max(maxDelta, delta)
      sumDelta += delta
    }
  assert(maxDelta <= tolerance, `${label}: ${different} channels differ, max delta ${maxDelta}, sum ${sumDelta}`)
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
    ['terrain/water', '/assets/terrain/water/texture.json'],
    ['terrain/deep-water', '/assets/terrain/deep-water/texture.json'],
    ['relief-borders/desert', '/assets/border/relief-borders/desert/texture.json'],
    ['relief-borders/water', '/assets/border/relief-borders/water/texture.json'],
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

  const makeGenerationMap = (size: number) => {
    const context = { app, players: [] } as unknown as ConstructorParameters<typeof GameMap>[0]
    const world = new GameMap(context)
    Object.assign(context, { map: world })
    world.size = size
    world.grid = Array.from({ length: size + 1 }, (_, i) =>
      Array.from({ length: size + 1 }, (_, j) => {
        const type = ['Grass', 'Desert', 'Water', 'DeepWater'][(i + j) % 4]
        const cell = new GenerationCell({ i, j, z: (i + j) % 3, type }, context as never)
        if ((i + j) % 7 === 0) cell.setWaterBorder('water-borders/desert', 0)
        if ((i + j) % 5 === 0) cell.setReliefBorder(13 + (i % (type === 'Water' || type === 'DeepWater' ? 7 : 12)), 16)
        if ((i + j) % 9 === 0) cell.setDesertBorder('north')
        if ((i + j) % 11 === 0) cell.setDeepWaterBorder('west')
        if (i % 7 === 0 && j % 5 === 0)
          for (const [label, zIndex] of [
            [LABEL_TYPES.floor, -1],
            [LABEL_TYPES.set, 10],
          ] as const) {
            const decoration = new Sprite(Assets.cache.get('terrain/grass').textures['000.png'])
            decoration.label = label
            decoration.position.set(1.5, 2)
            decoration.anchor.set(0.5)
            decoration.zIndex = zIndex
            cell.addChild(decoration)
          }
        cell.solid = i % 6 === 0
        cell.viewed = j % 3 === 0
        return cell
      })
    )
    world.terrainBackfill = new Container()
    const fill = new Sprite(Assets.cache.get('terrain/grass').textures['000.png'])
    fill.position.set(-32, 0)
    world.terrainBackfill.addChild(fill)
    const currentCell = world.grid[1][1]
    const entity = {
      currentCell,
      dest: currentCell,
      previousDest: currentCell,
      path: [currentCell, world.grid[2][2]],
      x: 0,
      y: 0,
      z: 0,
    }
    currentCell.has = entity as never
    world.resources.add(entity as never)
    return { world, entity }
  }
  const oldWorld = makeGenerationMap(31),
    newWorld = makeGenerationMap(31)
  const bake = (entry: typeof oldWorld, legacy: boolean) => {
    const start = performance.now()
    if (legacy) entry.world.mapFog._materializeGenerationCells()
    entry.world.mapFog.bakeTerrainToChunks()
    return performance.now() - start
  }
  const beforeBakeMs = bake(oldWorld, true),
    afterBakeMs = bake(newWorld, false)
  for (const entry of [oldWorld, newWorld]) {
    assert(entry.world.grid[1][1] instanceof RuntimeCell, 'generation cell was not compacted')
    assert(
      entry.entity.currentCell === entry.world.grid[1][1] &&
        entry.entity.dest === entry.world.grid[1][1] &&
        entry.entity.previousDest === entry.world.grid[1][1] &&
        entry.entity.path[1] === entry.world.grid[2][2],
      'gameplay cell references were not relinked'
    )
  }
  const state = (world: GameMap) =>
    world.grid.map(row =>
      row.map(cell => {
        const runtime = cell as RuntimeCell
        return [
          runtime.x,
          runtime.y,
          runtime.z,
          runtime.zIndex,
          runtime.type,
          runtime.category,
          runtime.color,
          runtime.solid,
          runtime.visible,
          runtime.viewed,
          runtime.inclined,
          runtime.border,
          runtime.waterBorder,
          runtime.terrainTextureName,
          runtime._terrainAppearance.relief,
          [...(runtime._terrainAppearance.desertBorders || [])],
          [...(runtime._terrainAppearance.deepWaterBorders || [])],
          runtime._terrainAppearance.waterBorder,
          runtime.terrainSet ? [runtime.terrainSet.x, runtime.terrainSet.y, runtime.terrainSet.zIndex] : null,
        ]
      })
    )
  assert(
    JSON.stringify(state(oldWorld.world)) === JSON.stringify(state(newWorld.world)),
    'runtime terrain state differs'
  )
  for (const left of [-1000, -320.5, 0, 400]) {
    const viewport = { visibleLeft: left, visibleTop: 0, visibleWidth: 900, visibleHeight: 600 }
    const pixels = (world: GameMap) => {
      world.mapFog.updateTerrainTextures(viewport, 128)
      const root = new Container()
      root.addChild(world)
      const rt = RenderTexture.create({ width: 900, height: 600 })
      app.renderer.render({ container: root, target: rt, transform: new Matrix().translate(-left, 0), clear: true })
      const result = app.renderer.extract.pixels(rt).pixels.slice()
      root.removeChild(world)
      root.destroy()
      rt.destroy(true)
      return result
    }
    equalPixels(pixels(oldWorld.world), pixels(newWorld.world), `direct generation at ${left}`)
  }
  report(
    `PASS direct generation: 4 pixel-identical views, runtime state and entity/path links; 1024 cells before ${beforeBakeMs.toFixed(1)} ms, after ${afterBakeMs.toFixed(1)} ms (single-run diagnostic)`
  )
  oldWorld.world.destroy({ children: true })
  newWorld.world.destroy({ children: true })
  if (new URLSearchParams(location.search).has('benchmark')) {
    const timings = [[], []] as number[][]
    for (let trial = 0; trial < 3; trial++)
      for (const legacy of trial % 2 ? [false, true] : [true, false]) {
        const entry = makeGenerationMap(127)
        timings[legacy ? 0 : 1].push(bake(entry, legacy))
        entry.world.destroy({ children: true })
        await new Promise(resolve => setTimeout(resolve, 0))
      }
    report(
      `BENCH terrain preparation, 16384 cells, 3 runs: before ${timings[0].sort((a, b) => a - b)[1].toFixed(1)} ms, after ${timings[1].sort((a, b) => a - b)[1].toFixed(1)} ms (median; excludes initial generation and on-demand GPU tile baking)`
    )
  }

  let visionStep = 0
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
            isViewed: (i: number, j: number) => i + j < 18 + visionStep,
            isVisible: (i: number, j: number) => i > 2 + visionStep && j < 7,
          },
        },
        performance: {
          measure: (_name: string, callback: () => unknown) => callback(),
          record: () => {},
        },
      },
      addChild: root.addChild.bind(root),
    }
    const fog = legacy ? new ReferenceViewportFogRenderer(fogMap as never) : new ViewportFogRenderer(fogMap as never)
    fog.initialize()
    return fog
  }
  const before = createFog(true),
    after = createFog(false)
  const maskPixels = (
    fog: ViewportFogRenderer | ReferenceViewportFogRenderer,
    key: 'darknessTexture' | 'fogTexture',
    viewport: { visibleLeft: number; visibleTop: number; visibleWidth: number; visibleHeight: number },
    zoom: number
  ) => {
    const sprite = new Sprite(fog[key]!)
    sprite.position.set(fog.left, fog.top)
    const scene = new Container()
    scene.addChild(sprite)
    const rt = RenderTexture.create({ width: viewport.visibleWidth * zoom, height: viewport.visibleHeight * zoom })
    app.renderer.render({
      container: scene,
      target: rt,
      transform: new Matrix().translate(-viewport.visibleLeft, -viewport.visibleTop).scale(zoom, zoom),
      clear: true,
    })
    const pixels = app.renderer.extract.pixels(rt).pixels.slice()
    scene.destroy({ children: true, texture: false, textureSource: false })
    rt.destroy(true)
    return pixels
  }
  let comparisons = 0
  let stableTexture: RenderTexture | null | undefined
  for (let frame = 0; frame < 28; frame++) {
    const left = [-320, -312, -320, -312, -127.3, 0, 64, 800][frame % 8]
    const viewport = {
      visibleLeft: left,
      visibleTop: -32,
      visibleWidth: frame < 24 ? 640 : [320, 960, 640, 800][frame - 24],
      visibleHeight: 480,
    }
    if (frame === 8) visionStep = 2
    if (frame === 16) {
      before.map.revealTerrain = true
      after.map.revealTerrain = true
    }
    before.update(viewport, true)
    after.update(viewport, true)
    if (frame === 0) stableTexture = after.fogTexture
    if (frame < 4) assert(after.fogTexture === stableTexture, 'small pans recreated the fog texture')
    for (const key of ['darknessTexture', 'fogTexture'] as const) {
      for (const zoom of [0.5, 1, 1.5]) {
        equalPixels(
          maskPixels(before, key, viewport, zoom),
          maskPixels(after, key, viewport, zoom),
          `${key} frame ${frame}, zoom ${zoom}`,
          // Different cache dimensions change normalized UV rounding during
          // fractional scaling. Native-size masks must still match exactly.
          zoom === 1 ? 0 : 1
        )
        comparisons++
      }
    }
  }
  before.destroy()
  after.destroy()
  report(
    `PASS fog: ${comparisons} viewport-mask comparisons; exact at native size, at most 1/255 rounding at fractional zoom; stable textures, visibility updates, reveal and resizing`
  )
  report('ALL RENDER REGRESSIONS PASSED')
  document.title = 'PASS — rendering regressions'
}
run().catch(error => {
  report(`FAIL ${error.stack || error}`)
  document.title = 'FAIL — rendering regressions'
})
