import {
  throttle,
  throttleByKey,
  canvasDrawDiamond,
  canvasDrawRectangle,
  canvasDrawStrokeRectangle,
  playerCanSeeInstance,
} from '../lib'
import { CELL_WIDTH, CELL_HEIGHT, FAMILY_TYPES } from '../constants'
import type { MinimapHostLike } from '../types/context'
import type { PlayerLike } from '../types/player'
import type { ResourceEntity, RuntimeEntity } from '../types/entities'

function terrainColor(value: string | number | undefined): string {
  return typeof value === 'string' ? value : ''
}

function isResourceEntity(instance: RuntimeEntity | null | undefined): instance is ResourceEntity {
  return instance?.family === FAMILY_TYPES.resource
}

export class MinimapManager {
  private layerCommands = new WeakMap<HTMLCanvasElement, Array<string | number>>()
  private minimapParams?: { size: number; alpha: number; factor: number; translate: number }
  menu: MinimapHostLike
  miniMapAlpha: number
  updatePlayerMiniMap: (owner: PlayerLike) => void
  updateResourcesMiniMap: () => void
  updateCameraMiniMap: () => void

  constructor(menu: MinimapHostLike) {
    this.menu = menu
    this.miniMapAlpha = 1.284

    this.updatePlayerMiniMap = throttleByKey(
      this.updatePlayerMiniMapEvt.bind(this),
      500,
      (owner: PlayerLike) => owner?.label ?? owner
    )
    this.updateResourcesMiniMap = throttle(this.updateResourcesMiniMapEvt.bind(this), 500)
    this.updateCameraMiniMap = throttle(this.updateCameraMiniMapEvt.bind(this), 100)
  }

  getMinimapFactor(): number {
    const { map } = this.menu.context
    return ((CELL_WIDTH / 2 + (map.size * CELL_WIDTH) / 2) / 234) * 2
  }

  getMinimapParams(): { factor: number; translate: number } {
    const size = this.menu.context.map.size
    if (this.minimapParams?.size === size && this.minimapParams.alpha === this.miniMapAlpha) return this.minimapParams
    const factor = this.getMinimapFactor() / this.miniMapAlpha
    const translate = (CELL_WIDTH / 2 + (size * CELL_WIDTH) / 2) / 2 / factor
    this.minimapParams = { size, alpha: this.miniMapAlpha, factor, translate }
    return this.minimapParams
  }

  initMiniMap(): void {
    const { menu } = this
    const { map } = menu.context
    const { factor, translate } = this.getMinimapParams()

    for (const canvas of [menu.terrainMinimap, menu.cameraMinimap, menu.resourcesMinimap]) {
      canvas.getContext('2d')!.translate(translate, 0)
    }

    const N = map.size
    const canvasW = menu.terrainMinimap.width
    const canvasH = menu.terrainMinimap.height
    const centerX = 2 * translate
    const halfW = (N * CELL_WIDTH) / 2 / factor
    const halfH = (N * CELL_HEIGHT) / 2 / factor

    const px = (v: number) => `${((v / canvasW) * 100).toFixed(2)}%`
    const py = (v: number) => `${((v / canvasH) * 100).toFixed(2)}%`

    menu.bottombarMap.style.clipPath = `polygon(${px(centerX)} 0%, ${px(centerX + halfW)} ${py(halfH)}, ${px(centerX)} ${py(halfH * 2)}, ${px(centerX - halfW)} ${py(halfH)})`

    if (map.revealEverything || map.revealTerrain) {
      this.revealTerrainMinimap()
    }
  }

  revealTerrainMinimap(): void {
    const { menu } = this
    const { map } = menu.context
    const canvas = menu.terrainMinimap
    const context = canvas.getContext('2d')!
    const { factor, translate } = this.getMinimapParams()

    context.clearRect(-translate, 0, canvas.width, canvas.height)
    for (let i = 0; i <= map.size; i++) {
      for (let j = 0; j <= map.size; j++) {
        const cell = map.grid[i][j]
        canvasDrawDiamond(
          context,
          cell.x / factor + translate,
          cell.y / factor,
          CELL_WIDTH / factor + 1,
          CELL_HEIGHT / factor + 1,
          terrainColor(cell.color)
        )
      }
    }
  }

  rebuildTerrainMiniMapFromViews(): void {
    const { menu } = this
    const { map, player } = menu.context
    const canvas = menu.terrainMinimap
    const context = canvas.getContext('2d')!
    const { factor, translate } = this.getMinimapParams()

    context.clearRect(-translate, 0, canvas.width, canvas.height)
    if (!player?.views) return

    for (let i = 0; i <= map.size; i++) {
      for (let j = 0; j <= map.size; j++) {
        if (!player.views.isViewed(i, j)) continue
        const cell = map.grid[i][j]
        canvasDrawDiamond(
          context,
          cell.x / factor + translate,
          cell.y / factor,
          CELL_WIDTH / factor + 1,
          CELL_HEIGHT / factor + 1,
          terrainColor(cell.color)
        )
      }
    }
  }

  updateTerrainMiniMap(i: number, j: number): void {
    const { menu } = this
    const { map } = menu.context
    const canvas = menu.terrainMinimap
    const context = canvas.getContext('2d')!
    const { factor, translate } = this.getMinimapParams()
    const cell = map.grid[i][j]

    canvasDrawDiamond(
      context,
      cell.x / factor + translate,
      cell.y / factor,
      CELL_WIDTH / factor + 1,
      CELL_HEIGHT / factor + 1,
      terrainColor(cell.color)
    )
    if (isResourceEntity(cell.has)) {
      this.updateResourceMiniMap(cell.has)
    }
  }

  updateResourceMiniMap(resource: ResourceEntity): void {
    const { menu } = this
    const { map } = menu.context
    if (!map.showResources) return

    this.layerCommands.delete(menu.resourcesMinimap)
    const context = menu.resourcesMinimap.getContext('2d')!
    const { factor, translate } = this.getMinimapParams()
    const squareSize = 4
    canvasDrawRectangle(
      context,
      resource.x / factor - squareSize / 2 + translate,
      resource.y / factor - squareSize / 2,
      squareSize,
      squareSize,
      resource.color ?? ''
    )
  }

  updateResourcesMiniMapEvt(): void {
    const { menu } = this
    const { map, player } = menu.context
    const canvas = menu.resourcesMinimap
    const context = canvas.getContext('2d')!
    const { factor, translate } = this.getMinimapParams()
    const squareSize = 4

    const commands: Array<string | number> = []
    if (map.showResources) {
      map.resources.forEach(resource => {
        if (resource.color && (player?.views?.isViewed(resource.i, resource.j) || map.revealEverything)) {
          commands.push(
            resource.x / factor - squareSize / 2 + translate,
            resource.y / factor - squareSize / 2,
            squareSize,
            squareSize,
            resource.color
          )
        }
      })
    }
    this.drawRectangleLayer(canvas, context, translate, commands)
  }

  private drawRectangleLayer(
    canvas: HTMLCanvasElement,
    context: CanvasRenderingContext2D,
    translate: number,
    commands: Array<string | number>
  ): void {
    const signature = [canvas.width, canvas.height, translate, ...commands]
    const previous = this.layerCommands.get(canvas)
    if (previous?.length === signature.length && previous.every((value, index) => value === signature[index])) return
    context.clearRect(-translate, 0, canvas.width, canvas.height)
    for (let index = 0; index < commands.length; index += 5) {
      canvasDrawRectangle(
        context,
        commands[index] as number,
        commands[index + 1] as number,
        commands[index + 2] as number,
        commands[index + 3] as number,
        commands[index + 4] as string
      )
    }
    this.layerCommands.set(canvas, signature)
  }

  updateCameraMiniMapEvt(): void {
    const { menu } = this
    const { controls } = menu.context
    const canvas = menu.cameraMinimap
    const context = canvas.getContext('2d')!
    const { factor, translate } = this.getMinimapParams()
    const { visibleLeft, visibleTop, visibleWidth, visibleHeight } = controls.getViewportMetrics()

    context.clearRect(-translate, 0, canvas.width, canvas.height)
    canvasDrawStrokeRectangle(
      context,
      visibleLeft / factor + translate,
      visibleTop / factor,
      visibleWidth / factor,
      visibleHeight / factor,
      'white'
    )
  }

  updatePlayerMiniMapEvt(owner: PlayerLike): void {
    if (!owner) return

    const { menu } = this
    const { map, player } = menu.context
    const squareSize = 4
    const { factor, translate } = this.getMinimapParams()
    const color = owner.colorHex
    const id = `minimap-${owner.label}`

    let canvas: HTMLCanvasElement
    let context: CanvasRenderingContext2D
    const existing = menu.playersMinimap.find(p => p.id === id)
    if (existing) {
      canvas = existing.canvas
      context = existing.context
    } else {
      canvas = document.createElement('canvas')
      context = canvas.getContext('2d')!
      context.translate(translate, 0)
      menu.playersMinimap.push({ id, canvas, context })
      menu.bottombarMap.appendChild(canvas)
    }

    const commands: Array<string | number> = []
    const isVisible = (instance: RuntimeEntity) => map.revealEverything || playerCanSeeInstance(instance, player)
    for (const building of owner.buildings) {
      if (!isVisible(building)) continue
      const { x, y, size = 0, selected } = building
      const finalSize = squareSize + size
      commands.push(
        x / factor - finalSize / 2 + translate,
        y / factor - finalSize / 2,
        finalSize,
        finalSize,
        selected ? 'white' : color
      )
    }
    for (const unit of owner.units) {
      if (!isVisible(unit)) continue
      const { x, y, selected } = unit
      commands.push(
        x / factor - squareSize / 2 + translate,
        y / factor - squareSize / 2,
        squareSize,
        squareSize,
        selected ? 'white' : color
      )
    }
    this.drawRectangleLayer(canvas, context, translate, commands)
  }
}
