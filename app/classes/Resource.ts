import { Sprite, Assets, Polygon, AnimatedSprite } from 'pixi.js'
import {
  getInstanceZIndex,
  playerCanSeeInstance,
  randomRange,
  drawInstanceBlinkingSelection,
  getActionCondition,
  bindAnimatedSpriteToTicker,
  getAnimationFrames,
  getDeterministicCellVariant,
  getTexture,
  getTextureSheet,
  getTextureByFrame,
  playSoundCue,
  playSelectionSound,
  textureRefToString,
} from '../lib'
import {
  TYPE_ACTION,
  CELL_WIDTH,
  CELL_HEIGHT,
  FAMILY_TYPES,
  PLAYER_TYPES,
  LABEL_TYPES,
  RESOURCE_TYPES,
  SOUND_CUES,
} from '../constants'
import { Instance } from './Instance'
import { ResourceInterface } from '../ui/ResourceInterface'
import type { FederatedPointerEvent, Texture } from 'pixi.js'
import type { GameContextLike } from '../types/context'
import type { RuntimeEntity } from '../types/entities'
import type { ResourceConfig } from '../types/config'
import type { EntityInterfaceLike, ResourceEntity, UnitEntity, UnitSounds } from '../types/entities'
import type { PlayerLike } from '../types/player'
import type { TextureRef } from '../lib'

type ResourceAssetList = TextureRef[]
type ResourceAssetsByTerrain = Record<string, ResourceAssetList>
type ResourceAssets = string | TextureRef | ResourceAssetList | ResourceAssetsByTerrain
type ResourceDefinition = ResourceConfig & {
  assets: ResourceAssets
  lifecycleAssets?: {
    fallen?: string
    cut?: string
  }
  isAnimated?: boolean
  sounds?: UnitSounds
}
type ResourceConfigCache = {
  resources: Record<string, ResourceDefinition>
  units: {
    Villager: {
      sounds: UnitSounds
    }
  }
}
type UnitWithResourceCommands = UnitEntity & Record<string, ((target: RuntimeEntity) => void) | undefined>
type PlayerWithResourceMemory = PlayerLike & Record<string, Set<RuntimeEntity> | undefined>
type TextureWithCacheIds = Texture & { textureCacheIds?: string[] }

export type ResourceOptions = Partial<ResourceDefinition> & { i: number; j: number; type: string }

function getResourceConfig(): ResourceConfigCache {
  return Assets.cache.get('config') as ResourceConfigCache
}

function getTerrainAssets(
  assets: ResourceAssets | undefined,
  terrainType: string
): string | TextureRef | ResourceAssetList | undefined {
  if (!assets) return undefined
  if (typeof assets === 'string' || Array.isArray(assets)) return assets
  if ('sheet' in assets) return assets as TextureRef
  const terrainAssets = assets as ResourceAssetsByTerrain
  return terrainAssets[terrainType] || Object.values(terrainAssets).find(value => Array.isArray(value))
}

export class Resource extends Instance implements ResourceEntity {
  resourceInterface: ResourceInterface
  quantity!: number
  interface: EntityInterfaceLike
  declare sprite: Sprite | AnimatedSprite
  totalQuantity!: number
  isAnimated?: boolean
  assets!: ResourceAssets
  lifecycleAssets?: ResourceDefinition['lifecycleAssets']
  textureName!: string
  category?: string
  sounds?: UnitSounds

  constructor(options: ResourceOptions, context: GameContextLike) {
    super(context)

    const {
      context: { map },
    } = this

    this.family = FAMILY_TYPES.resource
    this.resourceInterface = new ResourceInterface(this)
    this.size = 1

    Object.assign(this, options)
    const config = getResourceConfig()
    Object.assign(this, config.resources[this.type])

    this.quantity = this.quantity ?? this.totalQuantity
    this.hitPoints = this.hitPoints ?? this.totalHitPoints
    this.x = map.grid[this.i][this.j].x
    this.y = map.grid[this.i][this.j].y
    this.z = map.grid[this.i][this.j].z
    this.zIndex = getInstanceZIndex(this)
    this.visible = false

    // Set solid zone
    const cell = map.grid[this.i][this.j]
    cell.solid = true
    cell.has = this

    this.eventMode = 'auto'

    this.interface = {
      info: (element: HTMLElement) => {
        const data = config.resources[this.type]
        this.setDefaultInterface(element, data)
      },
    }
    if (this.isAnimated) {
      const spritesheetJump = Assets.cache.get(this.assets as string)
      const animatedSprite = new AnimatedSprite(getAnimationFrames(spritesheetJump.textures) as Texture[])
      bindAnimatedSpriteToTicker(animatedSprite, this.context.app)
      animatedSprite.play()
      animatedSprite.animationSpeed = 0.2
      this.sprite = animatedSprite
    } else {
      const terrainAssets = getTerrainAssets(this.assets, cell.type)
      const textureRef =
        this.textureName ||
        (typeof terrainAssets === 'string'
          ? { sheet: terrainAssets, frame: 0 }
          : Array.isArray(terrainAssets)
            ? map.randomItem(terrainAssets)
            : terrainAssets)
      if (!textureRef) {
        throw new Error(`Missing texture for resource ${this.type} on ${cell.type}`)
      }
      const texture = getTexture(textureRef, Assets)
      const textureFile =
        (texture as TextureWithCacheIds).textureCacheIds?.[0] || `${textureRefToString(textureRef)}.png`
      const spritesheet = Assets.cache.get(getTextureSheet(textureRef))
      this.textureName = textureRefToString(textureRef)
      this.sprite = Sprite.from(texture)
      this.sprite.hitArea =
        spritesheet?.data?.frames?.[textureFile]?.hitArea && new Polygon(spritesheet.data.frames[textureFile].hitArea)
    }

    const interactiveSprite = this.sprite as Sprite & { updateAnchor?: boolean }
    interactiveSprite.updateAnchor = true
    interactiveSprite.label = LABEL_TYPES.sprite
    if (this.sprite) {
      interactiveSprite.eventMode = 'static'
      interactiveSprite.roundPixels = true

      this.sprite.on('pointertap', () => {
        const {
          context: { player, menu, controls, editor },
        } = this
        if (editor?.handleEntityInteraction(this) || controls.isInteractionBlocked()) return
        if (!player.selectedUnits.length && (playerCanSeeInstance(this, player) || map.revealEverything)) {
          player.unselectAll()
          this.select()
          menu.setBottombar(this)
          player.selectedOther = this
          playSelectionSound(this)
        }
      })
      this.sprite.on('pointerup', (evt: FederatedPointerEvent) => {
        const {
          context: { player, controls, editor },
        } = this
        if (editor?.handleEntityInteraction(this)) return
        const action = (TYPE_ACTION as Record<string, string>)[this.category || this.type]
        if (controls.rallyPointController?.active) {
          controls.mouse.prevent = true
          controls.rallyPointController.handleMouseUpOnEntity(this)
          return
        }
        if (controls.mouseBuilding || controls.mouseRectangle || !controls.isMouseInApp(evt)) {
          return
        }
        controls.mouse.prevent = true
        let hasActionOrder = false
        let hasFallbackOrder = false
        let hasSilentCommandOrder = false
        for (let i = 0; i < player.selectedUnits.length; i++) {
          const unit = player.selectedUnits[i]
          if (getActionCondition(unit, this, action)) {
            hasActionOrder = true
            if (this.category === 'Fish' && unit.silentWorkSounds?.includes('fishing')) {
              hasSilentCommandOrder = true
            }
            const sendToFunc = `sendTo${this.category || this.type}`
            const dynamicUnit = unit as UnitWithResourceCommands
            typeof dynamicUnit[sendToFunc] === 'function' ? dynamicUnit[sendToFunc]?.(this) : unit.sendTo(this)
          } else {
            hasFallbackOrder = true
            unit.sendTo(this)
          }
        }
        if (hasActionOrder) {
          drawInstanceBlinkingSelection(this)
        }
        if (hasFallbackOrder) {
          playSoundCue(SOUND_CUES.unit.militaryCommand)
        } else if (hasActionOrder && !hasSilentCommandOrder) {
          playSoundCue(this.sounds?.command ?? getResourceConfig().units.Villager.sounds.command)
        }
      })

      this.addChild(this.sprite)
    }
    map.addToInstanceBucket(this)
  }

  override die(immediate?: boolean) {
    if (this.isDead) {
      return
    }
    const {
      context: { player, players, map, menu },
    } = this
    if (this.selected && player.selectedOther === this) {
      player.unselectAll()
    }
    const listName = 'founded' + this.type + 's'
    for (let i = 0; i < players.length; i++) {
      if (players[i].type === PLAYER_TYPES.ai && (map.revealEverything || players[i].views.isVisible(this.i, this.j))) {
        const list = (players[i] as PlayerWithResourceMemory)[listName]
        if (list) {
          list.delete(this)
        }
      }
    }
    map.resources.delete(this)
    menu.updateResourcesMiniMap()
    map.removeFromInstanceBucket(this)
    this.isDead = true
    for (const observer of players) observer.views.observeTarget?.(this, map.revealEverything)
    if (this.type === RESOURCE_TYPES.tree && !immediate) {
      this.onTreeDie()
    } else {
      this.clear()
    }
  }

  setCuttedTreeTexture() {
    const { sprite } = this
    const sheetId = this.lifecycleAssets?.cut
    if (!sheetId) return
    const frameIndex = randomRange(0, 3)
    const texture = getTextureByFrame(sheetId, frameIndex, Assets)
    this.textureName = textureRefToString({ sheet: sheetId, frame: frameIndex })
    sprite.texture = texture
    const points = [-CELL_WIDTH / 2, 0, 0, -CELL_HEIGHT / 2, CELL_WIDTH / 2, 0, 0, CELL_HEIGHT / 2]
    sprite.hitArea = new Polygon(points)
    if (texture.defaultAnchor) {
      sprite.anchor.set(texture.defaultAnchor.x, texture.defaultAnchor.y)
    }
  }

  onTreeDie() {
    const {
      context: { map },
    } = this
    const sheetId = this.lifecycleAssets?.fallen
    if (!sheetId) return this.clear()
    const frameIndex = randomRange(0, 3)
    const texture = getTextureByFrame(sheetId, frameIndex, Assets)
    this.textureName = textureRefToString({ sheet: sheetId, frame: frameIndex })
    const { sprite } = this
    sprite.texture = texture
    sprite.eventMode = 'none'
    this.zIndex--
    if (map.grid[this.i][this.j].has === this) {
      map.grid[this.i][this.j].has = null
      map.grid[this.i][this.j].corpses.add(this)
      map.grid[this.i][this.j].solid = false
    }
  }

  clear() {
    if (this.isDestroyed) {
      return
    }
    const {
      context: { map },
    } = this
    this.isDestroyed = true
    for (const observer of this.context.players) observer.views.observeTarget?.(this, map.revealEverything)
    if (map.grid[this.i][this.j].has === this) {
      map.grid[this.i][this.j].has = null
      map.grid[this.i][this.j].solid = false
    }
    map.grid[this.i][this.j].corpses.delete(this)
    map.removeChild(this)
    this.destroy({ children: true, texture: false })
  }

  setDefaultInterface(element: HTMLElement, data: ResourceConfig) {
    return this.resourceInterface.setDefaultInterface(element, data)
  }

  refreshTextureForTerrain() {
    if (this.isAnimated || this.type !== RESOURCE_TYPES.tree) return

    const {
      context: { map },
    } = this
    const cell = map.grid[this.i]?.[this.j]
    const terrainAssets = getTerrainAssets(this.assets, cell?.type ?? '')
    if (!cell || !Array.isArray(terrainAssets) || !terrainAssets.length) return

    const textureRef = getDeterministicCellVariant(terrainAssets, this.i, this.j, map.seed)
    if (!textureRef) return
    const texture = getTexture(textureRef, Assets)
    if (!texture) return

    this.textureName = textureRefToString(textureRef)
    this.sprite.texture = texture
    if (texture.defaultAnchor) {
      this.sprite.anchor.set(texture.defaultAnchor.x, texture.defaultAnchor.y)
    }
  }

  syncWithCell() {
    const {
      context: { map },
    } = this
    const cell = map.grid[this.i]?.[this.j]
    if (!cell) return
    this.x = cell.x
    this.y = cell.y
    this.z = cell.z
    this.zIndex = getInstanceZIndex(this)
    this.visible = true
    this.refreshTextureForTerrain()
  }
}
