import { Sprite } from 'pixi.js'
import { CELL_DEPTH, LABEL_TYPES } from '../../constants'
import { cartesianToIsometric, getTerrainSetZIndex } from '../../lib'
import { Cell, type GenerationCell } from '../cell'
import { RuntimeCell } from '../cell/RuntimeCell'
import { captureTerrainDraws, type TerrainDraw } from './TerrainTextureCache'

/** Use one temporary cell per appearance, rather than one per grid position. */
export function prepareGenerationTerrain(grid: GenerationCell[][], context: ConstructorParameters<typeof Cell>[1]) {
  const templates = new Map<string, { cell: Cell; draws: TerrainDraw[] }>()
  const replacements = new Map<GenerationCell, RuntimeCell>()
  const cells: Array<{ source: GenerationCell; runtime: RuntimeCell; draws: TerrainDraw[] }> = []
  const sets: Sprite[] = []
  let completed = false
  try {
    for (const row of grid)
      for (const source of row) {
        // Replaying a shore border can call into gameplay. Keep the existing path
        // for that exceptional case, including its callback ordering.
        if (source._terrainAppearance.waterBorder && source.has) return null
        const appearance = source._terrainAppearance
        const key = JSON.stringify([
          source.type,
          source.terrainTextureName,
          appearance.waterBorder,
          appearance.relief,
          [...(appearance.desertBorders || [])],
          [...(appearance.deepWaterBorders || [])],
        ])
        let template = templates.get(key)
        if (!template) {
          const cell = new Cell(
            { i: 0, j: 0, type: source.type, textureName: source.terrainTextureName, skipFog: true },
            context
          )
          cell.visible = true
          template = { cell, draws: [] }
          templates.set(key, template)
          if (appearance.waterBorder)
            cell.setWaterBorder(appearance.waterBorder.resourceName, appearance.waterBorder.index)
          if (appearance.relief) cell.setReliefBorder(appearance.relief.index, appearance.relief.elevation)
          for (const direction of appearance.desertBorders || []) cell.setDesertBorder(direction)
          for (const direction of appearance.deepWaterBorders || []) cell.setDeepWaterBorder(direction)
          const draws = captureTerrainDraws(cell)
          if (!draws) return null
          template.draws = draws
        }
        const runtime = new RuntimeCell(source)
        const [x, y] = cartesianToIsometric(source.i, source.j)
        const baseY = y - source.z * CELL_DEPTH
        runtime.x = x
        runtime.y = baseY + template.cell.y
        runtime.zIndex = source.i + source.j
        runtime.visible = true
        runtime.category = template.cell.category
        runtime.color = template.cell.color
        runtime.assets = template.cell.assets
        runtime.inclined ||= template.cell.inclined
        runtime.border ||= template.cell.border
        runtime.waterBorder ||= template.cell.waterBorder
        const applied = template.cell._terrainAppearance
        runtime._terrainAppearance = {
          ...applied,
          relief: applied.relief ? { ...applied.relief } : null,
          desertBorders: applied.desertBorders ? new Set(applied.desertBorders) : null,
          deepWaterBorders: applied.deepWaterBorders ? new Set(applied.deepWaterBorders) : null,
        }
        const draws = template.draws.map(draw => ({
          ...draw,
          x: draw.x + x,
          y: draw.y + baseY,
          bounds: { ...draw.bounds, minX: draw.bounds.minX + x, minY: draw.bounds.minY + baseY },
        }))
        let hasSet = false
        for (const decoration of source.getTerrainDecorations()) {
          if (!(decoration instanceof Sprite)) return null
          const sprite = new Sprite(decoration.texture)
          sprite.label = decoration.label
          sprite.position.copyFrom(decoration.position)
          sprite.anchor.copyFrom(decoration.anchor)
          sprite.roundPixels = true
          sprite.eventMode = 'none'
          sprite.zIndex = decoration.zIndex
          if (!hasSet && sprite.label === LABEL_TYPES.set) {
            hasSet = true
            sprite.x += runtime.x
            sprite.y += runtime.y
            sprite.zIndex = getTerrainSetZIndex(runtime)
            runtime.terrainSet = sprite
            sets.push(sprite)
          } else {
            sprite.x += runtime.x
            sprite.y += runtime.y
            const captured = captureTerrainDraws(sprite)
            sprite.destroy({ texture: false, textureSource: false })
            if (!captured) return null
            draws.push(...captured)
          }
        }
        // Decoration ties retain their insertion order after the template shapes.
        draws.sort((a, b) => a.zIndex - b.zIndex)
        replacements.set(source, runtime)
        cells.push({ source, runtime, draws })
      }
    // Same stable order as the legacy terrain container's isometric sort.
    const draws = cells
      .slice()
      .sort((a, b) => a.runtime.zIndex - b.runtime.zIndex)
      .flatMap(cell => cell.draws)
    completed = true
    return { replacements, draws, sets, templateCount: templates.size }
  } finally {
    for (const { cell } of templates.values()) cell.destroy({ children: true, texture: false, textureSource: false })
    if (!completed) for (const sprite of sets) sprite.destroy({ texture: false, textureSource: false })
  }
}
