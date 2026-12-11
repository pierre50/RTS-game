import { Container, Matrix, RenderTexture, Sprite, Texture } from 'pixi.js'
import type { ContainerChild } from 'pixi.js'
import type { Bounds, Viewport } from '../../types/geometry'
import { rectangleIntersectsViewport } from '../../lib/graphics/chunkCulling'
import { partitionBounds } from '../../lib/graphics/partitionBounds'

type Renderer = {
  render(options: { container: Container; target: RenderTexture; transform: Matrix; clear: boolean }): void
}
type Host = {
  addChild<T extends ContainerChild>(child: T): T
  registerRenderChunk(objects: ContainerChild, bounds: Bounds): object
}
export type TerrainDraw = {
  zIndex: number
  texture: Texture
  x: number
  y: number
  anchorX: number
  anchorY: number
  alpha: number
  tint: number
  roundPixels: boolean
  blendMode: Sprite['blendMode']
  bounds: Bounds
}
type Tile = {
  bounds: Bounds
  draws: TerrainDraw[]
  sprite: Sprite
  texture: RenderTexture | null
  lastUsed: number
  needed: boolean
}
const CACHE_BYTES = 128 * 1024 * 1024

/** Snapshot a supported scene without retaining its display objects. */
export function captureTerrainDraws(scene: Container): TerrainDraw[] | null {
  const draws: TerrainDraw[] = []
  const capture = (node: Container, x = 0, y = 0, alpha = 1): boolean => {
    // The baked terrain uses translations and sprites. Keep the legacy baker
    // for any future terrain feature requiring a filter, mask or transform.
    if (
      node.rotation ||
      node.scale.x !== 1 ||
      node.scale.y !== 1 ||
      node.skew.x ||
      node.skew.y ||
      node.pivot.x ||
      node.pivot.y ||
      node.filters?.length ||
      node.mask
    )
      return false
    if (!node.visible || !node.renderable) return true
    x += node.x
    y += node.y
    alpha *= node.alpha
    if (node instanceof Sprite) {
      const { texture, anchor } = node
      draws.push({
        zIndex: node.zIndex,
        texture,
        x,
        y,
        anchorX: anchor.x,
        anchorY: anchor.y,
        alpha,
        tint: node.tint,
        roundPixels: node.roundPixels,
        blendMode: node.blendMode,
        bounds: {
          minX: x - anchor.x * texture.orig.width - 2,
          minY: y - anchor.y * texture.orig.height - 2,
          width: texture.orig.width + 4,
          height: texture.orig.height + 4,
        },
      })
    } else if (
      Reflect.has(node, 'renderPipeId') ||
      node.tint !== 0xffffff ||
      (node.blendMode !== 'inherit' && node.blendMode !== 'normal')
    )
      return false
    if (node.sortableChildren) node.sortChildren()
    for (const child of node.children) if (!capture(child, x, y, alpha)) return false
    return true
  }
  return capture(scene) ? draws : null
}

/** Immutable draw snapshots retain atlas textures, never cells or gameplay objects. */
export class TerrainTextureCache {
  private tiles: Tile[] = []
  private clock = 0
  private bytes = 0

  constructor(
    private host: Host,
    private renderer: Renderer,
    private byteLimit = CACHE_BYTES
  ) {}

  initialize(scene: Container, bounds: Bounds[]): boolean {
    const draws = captureTerrainDraws(scene)
    if (!draws) return false
    this.initializeDraws(draws, bounds)
    return true
  }

  initializeDraws(draws: TerrainDraw[], bounds: Bounds[]): void {
    const partitioned = partitionBounds(draws, bounds)
    for (let index = 0; index < bounds.length; index++) {
      const area = bounds[index]
      const sprite = new Sprite(Texture.EMPTY)
      sprite.position.set(area.minX, area.minY)
      sprite.zIndex = -1
      sprite.eventMode = 'none'
      sprite.label = 'terrainChunk'
      sprite.roundPixels = true
      this.host.addChild(sprite)
      this.host.registerRenderChunk(sprite, area)
      this.tiles.push({
        bounds: area,
        draws: partitioned[index],
        sprite,
        texture: null,
        lastUsed: 0,
        needed: false,
      })
    }
  }

  update(viewport: Viewport, margin = 128): void {
    this.clock++
    for (const tile of this.tiles) {
      tile.needed = rectangleIntersectsViewport(tile.bounds, viewport, margin)
      tile.sprite.renderable = tile.needed
      if (!tile.needed) continue
      tile.lastUsed = this.clock
      if (!tile.texture && tile.draws.length) this.render(tile)
    }
    if (this.bytes <= this.byteLimit) return
    const unused = this.tiles.filter(tile => tile.texture && !tile.needed).sort((a, b) => a.lastUsed - b.lastUsed)
    for (const tile of unused) {
      if (this.bytes <= this.byteLimit) break
      this.release(tile)
    }
  }

  private render(tile: Tile): void {
    const container = new Container()
    const texture = RenderTexture.create({ width: tile.bounds.width, height: tile.bounds.height })
    try {
      for (const draw of tile.draws) {
        const sprite = new Sprite(draw.texture)
        sprite.position.set(draw.x, draw.y)
        sprite.anchor.set(draw.anchorX, draw.anchorY)
        sprite.alpha = draw.alpha
        sprite.tint = draw.tint
        sprite.roundPixels = draw.roundPixels
        sprite.blendMode = draw.blendMode
        container.addChild(sprite)
      }
      // Preserve the original tile dimensions, fractional origin and draw order.
      this.renderer.render({
        container,
        target: texture,
        transform: new Matrix().translate(-tile.bounds.minX, -tile.bounds.minY),
        clear: true,
      })
      tile.texture = texture
      tile.sprite.texture = texture
      this.bytes += tile.bounds.width * tile.bounds.height * 4
    } catch (error) {
      texture.destroy(true)
      throw error
    } finally {
      container.destroy({ children: true, texture: false, textureSource: false })
    }
  }

  private release(tile: Tile): void {
    if (!tile.texture) return
    if (!tile.sprite.destroyed) tile.sprite.texture = Texture.EMPTY
    tile.texture.destroy(true)
    tile.texture = null
    this.bytes -= tile.bounds.width * tile.bounds.height * 4
  }

  destroy(): void {
    for (const tile of this.tiles) {
      this.release(tile)
      if (!tile.sprite.destroyed) tile.sprite.destroy({ texture: false, textureSource: false })
    }
    this.tiles.length = 0
  }
}
