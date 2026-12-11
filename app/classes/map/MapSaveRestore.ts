import type { ContainerChild } from 'pixi.js'
import { FAMILY_TYPES, PLAYER_TYPES } from '../../constants'
import { boardTransport } from '../../lib'
import type { AnimalEntity, BuildingEntity, RuntimeEntity, UnitEntity } from '../../types/entities'
import type { RuntimeCell } from '../../types/map'
import type { PlayerLike } from '../../types/player'
import type { SaveEntityState, SaveReference, SavedAIState, SavedEnemyMemoryState } from '../../types/save'
import type { MapGenerationMap } from './MapGeneration'

export type SavedPlayer = {
  type: string
  isPlayed?: boolean
  buildings?: SaveEntityState[]
  units?: SaveEntityState[]
  corpses?: SaveEntityState[]
  aiState?: SavedAIState
  selectedUnitLabels?: string[]
  selectedUnitLabel?: string | null
  selectedBuildingLabel?: string | null
  selectedOtherLabel?: string | null
}

type AIEnemyMemoryRuntime = {
  instance: RuntimeEntity
  label: string
  lastSeenAt: number
  visible?: boolean
  i: number
  j: number
  hitPoints?: number
  totalHitPoints?: number
}
type AIThreatRuntime = {
  target: RuntimeEntity | null
  attacker: RuntimeEntity | null
  lastSeenAt: number
  attackerFamily?: string
  attackerType?: string
  count?: number
}
type AIPlayerMemoryState = PlayerLike & {
  commander?: { restore(saved?: SavedAIState['command']): void }
  phase: string
  lastAttackWaveAt: number
  getNow(): number
  enemyUnitMemory: Map<string, AIEnemyMemoryRuntime>
  enemyBuildingMemory: Map<string, AIEnemyMemoryRuntime>
  navalOperation: {
    stage?: string
    startedAt?: number
    targetLabel?: string
    transportLabel?: string
    unitLabels?: string[]
    landingCell?: { i: number; j: number } | null
    loadShoreCell?: { i: number; j: number } | null
    loadCoastCell?: { i: number; j: number } | null
  } | null
  threatenedTargets: Map<string, AIThreatRuntime>
}
type RestoringMobileEntity = (UnitEntity | AnimalEntity) & {
  action?: string | null
  blockedGatherApproach?: { target: SaveReference | RuntimeEntity; action: string } | null
  buildQueue?: Array<string | BuildingEntity>
  commonSendTo?: UnitEntity['commonSendTo']
  getAction?: (name: string) => void
  loadedInTransport?: UnitEntity['loadedInTransport']
  path?: RuntimeCell[]
  previousDest?: RuntimeEntity | RuntimeCell | null
  sendTo?: UnitEntity['sendTo']
  setDest?: UnitEntity['setDest']
  setPath?: UnitEntity['setPath']
  stop?: UnitEntity['stop']
  work?: string | null
  targetMemory?: UnitEntity['targetMemory']
  previousTargetMemory?: UnitEntity['previousTargetMemory']
  resumeTargetOrder?: () => void
}
function isRuntimeEntity(value: ContainerChild | null): value is RuntimeEntity & ContainerChild {
  return Boolean(value && typeof (value as Partial<RuntimeEntity>).family === 'string')
}

function isRuntimeDestination(value: RuntimeEntity | RuntimeCell | null): value is RuntimeEntity {
  return Boolean(value && 'family' in value)
}
// --- Saved-game restore helpers -------------------------------------------------
// Shared by generateFromJSON and applySavedStateToGeneratedMap, which rebuild the
// same runtime cross-references (unit destinations, transport cargo, building
// assignments, AI memory) from a serialized save.

// A saved reference is either a [i, j] grid coordinate, a [i, j, label] tuple (an
// entity currently standing on a cell), or a bare label string (entity lookup).
function getDest(
  val: SaveReference | RuntimeEntity | RuntimeCell | null | undefined,
  map: MapGenerationMap
): RuntimeEntity | RuntimeCell | null {
  if (val) {
    if (Array.isArray(val)) {
      return val[2] ? getRuntimeEntityByLabel(map, val[2]) : map.grid[val[0]][val[1]]
    } else {
      return getRuntimeEntityByLabel(map, val as string)
    }
  }
  return null
}

function getRuntimeEntityByLabel(map: MapGenerationMap, label: string): RuntimeEntity | null {
  const child = map.getIndexedChildByLabel ? map.getIndexedChildByLabel(label) : map.getChildByLabel(label)
  return isRuntimeEntity(child) ? child : null
}

function isUnitEntity(entity: RuntimeEntity | null | undefined): entity is UnitEntity {
  return entity?.family === FAMILY_TYPES.unit
}

function isBuildingEntity(entity: RuntimeEntity | null | undefined): entity is BuildingEntity {
  return entity?.family === FAMILY_TYPES.building
}

// Saved references used for unit/building ownership links and AI memory always
// encode an entity label, never a bare grid cell, so this narrows the lookup above.
function getDestEntity(
  val: SaveReference | RuntimeEntity | RuntimeCell | null | undefined,
  map: MapGenerationMap
): RuntimeEntity | null {
  const dest = getDest(val, map)
  return isRuntimeDestination(dest) ? dest : null
}

function getDestUnit(
  val: SaveReference | RuntimeEntity | RuntimeCell | null | undefined,
  map: MapGenerationMap
): UnitEntity | null {
  const dest = getDestEntity(val, map)
  return isUnitEntity(dest) ? dest : null
}

function getDestBuilding(
  val: SaveReference | RuntimeEntity | RuntimeCell | null | undefined,
  map: MapGenerationMap
): BuildingEntity | null {
  const dest = getDestEntity(val, map)
  return isBuildingEntity(dest) ? dest : null
}

export function processUnit(unit: RestoringMobileEntity, context: MapGenerationMap): void {
  const restoringUnit = unit as RestoringMobileEntity
  if (unit.loadedInTransport) return
  const savedPath: RuntimeCell[] = Array.isArray(unit.path) ? unit.path : []
  const savedAction = unit.action
  const savedBuildQueue = Array.isArray(restoringUnit.buildQueue) ? restoringUnit.buildQueue : []
  if (!unit.isDead && unit.previousTargetMemory) unit.owner?.views.trackTarget?.(unit.previousTargetMemory)
  if (unit.previousDest) {
    unit.previousDest = getDest(unit.previousDest, context)
  }
  if (unit.targetMemory && unit.resumeTargetOrder && !unit.isDead) {
    unit.resumeTargetOrder()
  } else if (unit.dest && !unit.isDead) {
    const dest = getDest(unit.dest, context)
    if (dest) {
      unit.dest = null
      unit.path = []
      unit.setDest?.(dest)
      unit.action = savedAction
      const restoredPath = savedPath.map((cell: RuntimeCell) => context.grid[cell.i]?.[cell.j]).filter(Boolean)
      if (restoredPath.length) {
        unit.setPath?.(restoredPath)
      } else if (savedAction && unit.getAction) {
        unit.getAction(savedAction)
      } else {
        const destEntity = isRuntimeDestination(dest) ? dest : null
        unit.commonSendTo && destEntity
          ? unit.commonSendTo(destEntity, unit.work ?? '', savedAction ?? null, true, true, true)
          : unit.sendTo?.(dest, savedAction ?? undefined)
      }
    } else {
      unit.stop?.()
    }
  }
  if (savedBuildQueue.length) {
    unit.buildQueue = savedBuildQueue
      .map(item => (typeof item === 'string' ? getDestEntity(item, context) : item))
      .filter((entity): entity is BuildingEntity => Boolean(entity))
  }
  if (restoringUnit.blockedGatherApproach) {
    const saved = restoringUnit.blockedGatherApproach
    const target = getDestEntity(saved.target, context)
    unit.blockedGatherApproach = target ? { target, action: saved.action } : null
  }
}

export function restoreTransportCargo(
  player: PlayerLike,
  savedUnits: SaveEntityState[],
  context: MapGenerationMap
): void {
  for (let index = 0; index < player.units.length; index++) {
    const unit = player.units[index]
    const savedUnit = savedUnits[index]
    if (!unit || !savedUnit?.loadedInTransport) continue
    const transport = getDestEntity(savedUnit.loadedInTransport, context)
    if (transport) boardTransport(unit, transport)
  }
}

export function restorePlayerEntitiesFromSave(player: PlayerLike, savedPlayer: SavedPlayer): void {
  const { buildings, units, corpses } = savedPlayer
  player.buildings = (buildings || []).map(building => player.createBuilding({ ...building, skipBuiltEffects: true }))
  player.units = (units || [])
    .map(unit => player.createUnit?.({ ...unit, skipCreationSound: true }))
    .filter((unit): unit is NonNullable<typeof unit> => Boolean(unit))
  player.corpses = (corpses || [])
    .map(unit => player.createUnit?.({ ...unit, skipCreationSound: true }))
    .filter((unit): unit is NonNullable<typeof unit> => Boolean(unit))
}

export function restoreBuildingAssignments(
  player: PlayerLike,
  savedBuildings: SaveEntityState[],
  context: MapGenerationMap
): void {
  for (let index = 0; index < player.buildings.length; index++) {
    const building = player.buildings[index]
    const savedBuilding = savedBuildings[index]
    if (!building || !savedBuilding?.isUsedBy) continue
    const user = getDestEntity(savedBuilding.isUsedBy, context)
    if (user && !user.isDead && !user.isDestroyed) {
      building.isUsedBy = user
    }
  }
}

export function restoreSelection(player: PlayerLike, savedPlayer: SavedPlayer, context: MapGenerationMap): void {
  if (!savedPlayer?.isPlayed) return

  const savedUnitLabels = savedPlayer.selectedUnitLabels ?? []
  const selectedUnits = savedUnitLabels
    .map(label => getDestEntity(label, context))
    .filter(
      (unit): unit is UnitEntity =>
        Boolean(unit) && unit!.family === FAMILY_TYPES.unit && !unit!.isDead && !unit!.isDestroyed
    )
  selectedUnits.forEach(unit => unit.select?.())
  player.selectedUnits = selectedUnits
  player.selectedUnit = getDestUnit(savedPlayer.selectedUnitLabel, context) ?? selectedUnits[0] ?? null

  const selectedBuilding = getDestBuilding(savedPlayer.selectedBuildingLabel, context)
  if (selectedBuilding && !selectedBuilding.isDead && !selectedBuilding.isDestroyed) {
    selectedBuilding.select?.()
    player.selectedBuilding = selectedBuilding
  }

  const selectedOther = getDestEntity(savedPlayer.selectedOtherLabel, context)
  if (selectedOther && !selectedOther.isDead && !selectedOther.isDestroyed) {
    selectedOther.select?.()
    player.selectedOther = selectedOther
  }

  const { menu } = context.context
  if (player.selectedUnits.length) {
    menu?.setBottombar?.(player.selectedUnit ?? player.selectedUnits[0])
  } else if (player.selectedBuilding) {
    menu?.setBottombar?.(player.selectedBuilding)
  } else if (player.selectedOther) {
    menu?.setBottombar?.(player.selectedOther)
  }
}

export function restoreAIState(player: PlayerLike, savedPlayer: SavedPlayer, context: MapGenerationMap): void {
  if (player.type !== PLAYER_TYPES.ai || !savedPlayer?.aiState) return

  const state = savedPlayer.aiState
  // Narrowed to the concrete AI player's bookkeeping fields — see AIPlayerMemoryState.
  const aiPlayer = player as AIPlayerMemoryState
  aiPlayer.commander?.restore(state.command)
  const now = aiPlayer.getNow()
  const validPhases = new Set(['economy', 'military_build', 'attack'])
  if (state.phase && validPhases.has(state.phase)) {
    aiPlayer.phase = state.phase
  }

  if (Number.isFinite(state.lastAttackWaveAgo)) {
    aiPlayer.lastAttackWaveAt = now - Math.max(0, state.lastAttackWaveAgo ?? 0)
  } else if (Number.isFinite(state.lastAttackWaveAt) && Number.isFinite(state.savedAt)) {
    aiPlayer.lastAttackWaveAt = now - Math.max(0, (state.savedAt ?? 0) - (state.lastAttackWaveAt ?? 0))
  }

  const savedOperation = state.navalOperation
  aiPlayer.navalOperation =
    savedOperation?.stage && savedOperation.transportLabel
      ? {
          stage: savedOperation.stage,
          startedAt: now - Math.max(0, savedOperation.startedAgo ?? 0),
          targetLabel: savedOperation.targetLabel,
          transportLabel: savedOperation.transportLabel,
          unitLabels: savedOperation.unitLabels || [],
          landingCell: savedOperation.landingCell,
          loadShoreCell: savedOperation.loadShoreCell,
          loadCoastCell: savedOperation.loadCoastCell,
        }
      : null

  const restoreMemories = (
    savedMemories: SavedEnemyMemoryState[] | undefined,
    memoryMap: Map<string, AIEnemyMemoryRuntime>
  ) => {
    memoryMap.clear()
    for (const savedMemory of savedMemories || []) {
      if (!savedMemory || typeof savedMemory !== 'object') continue
      const instance = getDestEntity(savedMemory.instance, context)
      if (!instance || instance.isDead || instance.isDestroyed || !player.isEnemy?.(instance.owner)) continue

      player.rememberEnemy?.(instance)
      const memory = memoryMap.get(instance.label)
      if (!memory) continue
      memory.lastSeenAt = now - Math.max(0, (savedMemory.lastSeenAgo as number) || 0)
      memory.visible = player.views.isVisible(instance.i, instance.j)
      if (!memory.visible) {
        if (!Number.isFinite(savedMemory.i) || !Number.isFinite(savedMemory.j)) {
          memoryMap.delete(instance.label)
          continue
        }
        memory.i = savedMemory.i as number
        memory.j = savedMemory.j as number
        memory.hitPoints = savedMemory.hitPoints
        memory.totalHitPoints = savedMemory.totalHitPoints
      }
      if (instance.family === FAMILY_TYPES.building) player.foundedEnemyBuildings?.add(instance)
      if (instance.family === FAMILY_TYPES.unit) player.foundedEnemyUnits?.add(instance)
    }
  }
  restoreMemories(state.enemyUnits, aiPlayer.enemyUnitMemory)
  restoreMemories(state.enemyBuildings, aiPlayer.enemyBuildingMemory)

  aiPlayer.threatenedTargets.clear()
  for (const threat of state.threatenedTargets || []) {
    if (!threat || typeof threat !== 'object') continue
    const target = getDestEntity(threat.target, context)
    if (!target || target.isDead || target.isDestroyed) continue

    const attacker = getDestEntity(threat.attacker, context)
    const lastSeenAgo = Number.isFinite(threat.lastSeenAgo)
      ? Math.max(0, threat.lastSeenAgo ?? 0)
      : Number.isFinite(state.savedAt) && Number.isFinite(threat.lastSeenAt)
        ? Math.max(0, (state.savedAt ?? 0) - (threat.lastSeenAt ?? 0))
        : 0
    aiPlayer.threatenedTargets.set(target.label, {
      target,
      attacker: attacker || null,
      attackerFamily: attacker?.family || threat.attackerFamily || undefined,
      attackerType: attacker?.type || threat.attackerType || undefined,
      lastSeenAt: now - lastSeenAgo,
      count: Number.isFinite(threat.count) ? (threat.count ?? 0) : 0,
    })
  }
}

export function restorePlayerViewsAndFog(player: PlayerLike, map: MapGenerationMap): void {
  player.views.restoreViewers(name => getDestEntity(name, map))
  for (let i = 0; i <= map.size; i++) {
    for (let j = 0; j <= map.size; j++) {
      if (player.views.isViewed(i, j)) {
        player.views.onViewed?.(i, j)
      }
      if (player.isPlayed && player.views.isViewed(i, j)) {
        if (!player.views.isVisible(i, j)) {
          map.grid[i][j].setFog(true)
        } else {
          map.grid[i][j].removeFog()
        }
      }
    }
  }
}
