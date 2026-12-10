import { Application, Container, Graphics, RenderTexture, Sprite, Texture } from 'pixi.js'
import GameMap from '../../app/classes/map'

const output = document.createElement('pre')
document.body.appendChild(output)
const report = (message: string) => {
  output.textContent += `${message}\n`
}
const assert = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message)
}

async function run() {
  const app = new Application()
  await app.init({ width: 900, height: 600, antialias: false, resolution: 1, autoStart: false, preference: 'webgl' })
  const makeScene = (grouped: boolean) => {
    const root = new Container()
    const world = new GameMap({ app } as never)
    // Same production Map, with only the optimization toggled for comparison.
    if (!grouped) world.disableRenderGroup()
    root.addChild(world)
    const sprites = []
    for (let id = 0; id < 20000; id++) {
      const sprite = new Sprite(Texture.WHITE)
      sprite.position.set(((id * 73) % 1800) - 450, ((id * 41) % 1200) - 300)
      sprite.width = 4 + (id % 17)
      sprite.height = 4 + (id % 11)
      sprite.tint = (id * 17389) % 0xffffff
      sprite.alpha = id % 3 ? 1 : 0.5
      sprite.visible = id % 5 === 0
      sprite.zIndex = id % 37
      world.addChild(sprite)
      sprites.push(sprite)
    }
    const selection = new Graphics().ellipse(40, 30, 20, 10).stroke({ color: 0xffffff, width: 2 })
    selection.zIndex = 100
    world.addChild(selection)
    root.addChild(new Graphics().rect(5, 5, 100, 25).fill({ color: 0x333333, alpha: 0.8 }))
    return { root, world, sprites }
  }
  const before = makeScene(false),
    after = makeScene(true)
  const target = RenderTexture.create({ width: 900, height: 600 })
  const render = (scene: typeof before) => app.renderer.render({ container: scene.root, target, clear: true })
  for (let frame = 0; frame < 12; frame++) {
    const x = frame % 2 ? 8 : -8
    const zoom = [0.5, 1, 1.5][frame % 3]
    for (const scene of [before, after]) {
      scene.world.setCoordinate(x, frame * 3)
      scene.root.scale.set(zoom)
      scene.sprites[frame].visible = true
      scene.sprites[frame].x += 3
      scene.sprites[frame].zIndex = 400
    }
    render(before)
    const expected = app.renderer.extract.pixels(target).pixels.slice()
    render(after)
    const actual = app.renderer.extract.pixels(target).pixels
    let differences = 0
    for (let index = 0; index < expected.length; index++) if (expected[index] !== actual[index]) differences++
    assert(differences === 0, `frame ${frame}: ${differences} pixel channels differ`)
    const a = before.sprites[frame].getGlobalPosition(),
      b = after.sprites[frame].getGlobalPosition()
    assert(a.x === b.x && a.y === b.y, 'global positions changed')
  }
  report('PASS: 12 pixel-identical frames with camera movement, zoom, depth sorting, visibility and unit movement')
  for (const scene of [before, after]) scene.root.scale.set(1)
  const timings = [[], []] as number[][]
  for (let frame = 0; frame < 100; frame++) {
    for (const index of frame % 2 ? [1, 0] : [0, 1]) {
      const scene = [before, after][index]
      scene.world.setCoordinate(frame % 2 ? 8 : 0, frame % 2 ? 4 : 0)
      const start = performance.now()
      render(scene)
      if (frame >= 20) timings[index].push(performance.now() - start)
    }
    if (frame % 10 === 0) await new Promise(resolve => setTimeout(resolve, 0))
  }
  const summarize = (samples: number[]) => {
    samples.sort((a, b) => a - b)
    return { medianMs: samples[Math.floor(samples.length / 2)], p95Ms: samples[Math.floor(samples.length * 0.95)] }
  }
  report(
    JSON.stringify({
      sprites: 20000,
      visibleSprites: 4000,
      samples: 80,
      before: summarize(timings[0]),
      after: summarize(timings[1]),
    })
  )
  for (const scene of [before, after]) {
    let updates = 0
    for (const sprite of scene.sprites) {
      const original = sprite.updateLocalTransform
      sprite.updateLocalTransform = function () {
        updates++
        return original.call(this)
      }
    }
    scene.world.setCoordinate(16, 8)
    render(scene)
    report(`${scene === before ? 'Before' : 'After'}: ${updates} descendant transform updates for one camera movement`)
    assert(scene === before ? updates === 20000 : updates === 0, 'unexpected transform traversal')
  }
  before.root.destroy({ children: true })
  after.root.destroy({ children: true })
  target.destroy(true)
  app.destroy(true)
  report('PASS camera rendering: GPU timings are not measured; these are CPU render-submission times')
  document.title = 'PASS — camera rendering'
}
run().catch(error => {
  report(`FAIL ${error.stack || error}`)
  document.title = 'FAIL — camera rendering'
})
