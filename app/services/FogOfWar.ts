import { FAMILY_TYPES, PLAYER_TYPES, RESOURCE_TYPES } from '../constants'
import type { PerformanceMonitorLike } from '../types/context'
import type { RuntimeEntity } from '../types/entities'
import type { RuntimeCell, RuntimeMap } from '../types/map'
import type { PlayerLike } from '../types/player'
import type { VisionViewerRef } from '../types/vision'

type ViewerSet = Set<VisionViewerRef>
const sightOffsets = new Map<number, number[]>()

function offsetsForSight(sight: number): number[] {
  let offsets = sightOffsets.get(sight)
  if (!offsets) {
    offsets = []
    for (let i = -sight; i <= sight; i++) {
      for (let j = -sight; j <= sight; j++) {
        if (i * i + j * j <= sight * sight) offsets.push(i, j)
      }
    }
    sightOffsets.set(sight, offsets)
  }
  return offsets
}

type VisibilityContext = {
  performance?: PerformanceMonitorLike | null
  map?: {
    grid?: RuntimeCell[][]
    revealEverything?: boolean
  }
  player?: PlayerLike
  players?: PlayerLike[]
  editor?: object
}

type VisibilityOwner = Partial<PlayerLike> & {
  views?: PlayerLike['views']
  visiblePlayers?: () => PlayerLike[]
}

export type VisibilityEntity = {
  i: number
  j: number
  label: string
  visible?: boolean
  context?: VisibilityContext
  owner?: VisibilityOwner | null
  sight?: number
  isDead?: boolean
  visibleCells?: Set<number>
  _visibleScratch?: Set<number>
}

type DetectingEntity = RuntimeEntity & {
  detect: (instance: VisibilityEntity) => void
}

function canDetect(entity: RuntimeEntity): entity is DetectingEntity {
  return typeof (entity as { detect?: DetectingEntity['detect'] }).detect === 'function'
}

function syncVisibleSet(target: ViewerSet, source: ReadonlySet<VisionViewerRef>): void {
  if (target === source) return
  if (target.size === source.size) {
    let identical = true
    for (const item of source) {
      if (!target.has(item)) {
        identical = false
        break
      }
    }
    if (identical) return
  }

  target.clear()
  for (const item of source) {
    target.add(item)
  }
}

function updateAIKnowledge(globalCell: RuntimeCell, viewer: PlayerLike, { staticOnly = false } = {}): void {
  const owner = viewer
  const known = viewer.views.getKnownOccupant(globalCell.i, globalCell.j)
  if (
    !staticOnly &&
    known?.family === FAMILY_TYPES.resource &&
    (known !== globalCell.has || known.isDead || known.isDestroyed || (known.quantity ?? 0) <= 0)
  ) {
    owner.foundedTrees?.delete(known)
    owner.foundedBerrybushs?.delete(known)
    owner.foundedStones?.delete(known)
    owner.foundedGolds?.delete(known)
    owner.foundedFish?.delete(known)
  }

  if (globalCell.has && (!known || known.label !== globalCell.has.label)) {
    viewer.views.setKnownOccupant(globalCell.i, globalCell.j, globalCell.has)
    const { has } = globalCell

    if ((has.quantity ?? 0) > 0) {
      if (has.type === RESOURCE_TYPES.tree) owner.foundedTrees?.add(has)
      if (has.type === RESOURCE_TYPES.berrybush) owner.foundedBerrybushs?.add(has)
      if (has.type === RESOURCE_TYPES.stone) owner.foundedStones?.add(has)
      if (has.type === RESOURCE_TYPES.gold) owner.foundedGolds?.add(has)
      if (has.category === 'Fish' || has.type === RESOURCE_TYPES.salmon) owner.foundedFish?.add(has)
    }

    if (!staticOnly && has.family === FAMILY_TYPES.animal && !has.isDead && owner.foundedAnimals) {
      owner.foundedAnimals.add(has)
    }

    if (!staticOnly && has.family === FAMILY_TYPES.building && (has.hitPoints ?? 0) > 0 && owner.isEnemy?.(has.owner)) {
      owner.foundedEnemyBuildings?.add(has)
      owner.rememberEnemy?.(has)
    }

    if (!staticOnly && has.family === FAMILY_TYPES.unit && (has.hitPoints ?? 0) > 0 && owner.isEnemy?.(has.owner)) {
      owner.foundedEnemyUnits?.add(has)
      owner.rememberEnemy?.(has)
    }
  }
}

export function rehydrateAIKnowledge(viewer: PlayerLike, map: RuntimeMap): void {
  if (viewer.type !== PLAYER_TYPES.ai) return

  for (let i = 0; i < map.grid.length; i++) {
    const row = map.grid[i]
    if (!row) continue

    for (let j = 0; j < row.length; j++) {
      const globalCell = row[j]
      if (!globalCell || !viewer.views.isViewed(i, j)) continue

      updateAIKnowledge(globalCell, viewer, { staticOnly: !viewer.views.isVisible(i, j) })

      if (viewer.views.isVisible(i, j)) {
        for (const corpse of globalCell.corpses || []) {
          if (
            corpse.family === FAMILY_TYPES.animal &&
            corpse.isDead &&
            !corpse.isDestroyed &&
            (corpse.quantity ?? 0) > 0
          ) {
            viewer.foundedDeadAnimals?.add(corpse)
          }
        }
      }
    }
  }
}

export function updateVisibility(instance: VisibilityEntity): void {
  const performanceMonitor = instance.context?.performance
  if (performanceMonitor)
    return performanceMonitor.measureSampled('visibility.update', () => updateVisibilityNow(instance))
  return updateVisibilityNow(instance)
}

function updateVisibilityNow(instance: VisibilityEntity): void {
  const { i: cx, j: cy, sight = 0, owner, context, isDead } = instance
  const map = context?.map
  const player = context?.player
  if (!owner?.views || !player?.views || !map?.grid) return
  const ownerPlayer = owner as PlayerLike
  const sightSq = sight * sight
  const visiblePlayers = ownerPlayer.visiblePlayers ? ownerPlayer.visiblePlayers() : [ownerPlayer]

  const prevVisible = instance.visibleCells ?? new Set()
  const newVisible = instance._visibleScratch ?? new Set()
  newVisible.clear()

  if (
    !isDead &&
    Number.isInteger(cx) &&
    Number.isInteger(cy) &&
    Number.isInteger(sight) &&
    sight >= 0 &&
    sight <= owner.views.size
  ) {
    const offsets = offsetsForSight(sight)
    for (let offset = 0; offset < offsets.length; offset += 2) {
      const i = cx + offsets[offset],
        j = cy + offsets[offset + 1]
      if (i >= 0 && j >= 0 && i <= owner.views.size && j <= owner.views.size) newVisible.add(owner.views.index(i, j))
    }
  } else if (!isDead) {
    const minI = Math.max(cx - sight, 0)
    const maxI = Math.min(cx + sight, owner.views.size)
    const minJ = Math.max(cy - sight, 0)
    const maxJ = Math.min(cy + sight, owner.views.size)
    for (let i = minI; i <= maxI; i++) {
      for (let j = minJ; j <= maxJ; j++) {
        const dx = i - cx
        const dy = j - cy
        if (dx * dx + dy * dy <= sightSq) {
          newVisible.add(owner.views.index(i, j))
        }
      }
    }
  }

  for (const index of prevVisible) {
    if (!newVisible.has(index)) {
      const [i, j] = owner.views.coordinates(index)
      const globalCell = map.grid[i][j]
      for (const viewer of visiblePlayers) {
        if (globalCell.has) viewer.views.observeTarget?.(globalCell.has, map.revealEverything)
        viewer.views.removeViewer(i, j, instance)
      }
      syncVisibleSet(globalCell.viewBy, player.views.getViewers(i, j))

      if (!player.views.isVisible(i, j) && !map.revealEverything) {
        globalCell.setFog()
      }
    }
  }

  for (const index of newVisible) {
    if (!prevVisible.has(index)) {
      const [i, j] = owner.views.coordinates(index)
      const globalCell = map.grid[i][j]

      for (const viewer of visiblePlayers) {
        viewer.views.addViewer(i, j, instance)
        if (globalCell.has) viewer.views.observeTarget?.(globalCell.has, map.revealEverything)
        for (const corpse of globalCell.corpses ?? []) viewer.views.observeTarget?.(corpse, map.revealEverything)
        if (viewer.views.setViewed(i, j)) {
          viewer.cellViewed++
        }
        if (viewer.type === PLAYER_TYPES.ai) {
          updateAIKnowledge(globalCell, viewer)
        }
      }
      syncVisibleSet(globalCell.viewBy, player.views.getViewers(i, j))
      globalCell.updateVisible()

      if (!map.revealEverything && player.views.hasViewer(i, j, instance)) {
        globalCell.removeFog()
      }

      if (!context?.editor && globalCell.has && globalCell.has.sight && canDetect(globalCell.has)) {
        const distSq = (cx - globalCell.has.i) ** 2 + (cy - globalCell.has.j) ** 2
        if (distSq <= globalCell.has.sight ** 2) {
          globalCell.has.detect(instance)
        }
      }
    }
  }

  instance.visibleCells = newVisible
  instance._visibleScratch = prevVisible
  for (const observer of context?.players ?? [player]) {
    observer.views.observeTarget?.(instance, map.revealEverything)
  }
}
