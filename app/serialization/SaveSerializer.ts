import { filterObject, getGaiaAnimals } from '../lib'
import type { GameContextLike } from '../types/context'
import type { PlayerLike, VisionGridLike } from '../types/player'
import type { AssetAge } from '../types/pixi'
import type { RuntimeEntityBase } from '../types/entities'
import type { TargetMemory } from '../types/targetMemory'
import type {
  SavedAIState,
  SaveEntityState,
  SavePlayerState,
  SaveRallyPoint,
  SaveReference,
  SaveTechnologyState,
  SerializedSave,
} from '../types/save'

type GridPoint = { i: number; j: number }
type Destination = Partial<GridPoint & { x: number; y: number; label: string }>
type SpriteState = { currentFrame?: number; loop?: boolean }
type SerializableEntity = RuntimeEntityBase & {
  assault?: boolean
  ambientWalkAt?: number
  ambientCheckOriginMs?: number
  action?: string | null
  assetAge?: AssetAge
  assetCiv?: string
  assetType?: string
  blockedGatherApproach?: { target: { label?: string; i: number; j: number }; action: string } | null
  buildQueue?: { label?: string }[] | null
  currentSheet?: string
  degree?: number
  dest?: Destination | null
  direction?: number
  inactif?: boolean
  isBuilt?: boolean
  isUsedBy?: { label?: string } | null
  loadedInTransport?: { label?: string } | null
  loading?: number | null
  loadingType?: string | null
  loop?: boolean
  path?: GridPoint[]
  previousDest?: Destination | null
  previousWork?: string | null
  targetMemory?: TargetMemory | null
  previousTargetMemory?: TargetMemory | null
  queue?: string[]
  rallyPoint?: SaveRallyPoint | null
  realDest?: Destination | null
  isFleeing?: boolean
  sprite?: SpriteState | null
  technology?: SaveTechnologyState
  textureName?: string
  work?: string | null
}
type SerializablePlayer = PlayerLike & {
  commander?: { snapshot(): NonNullable<SavedAIState['command']> }
  aiState?: SavedAIState
  difficulty?: string
  enemyBuildingMemory?: Map<string, ThreatMemory>
  enemyUnitMemory?: Map<string, ThreatMemory>
  getNow?: () => number
  hasBuilt?: string[]
  lastAttackWaveAt?: number
  navalOperation?: {
    stage?: string
    startedAt?: number
    targetLabel?: string
    transportLabel?: string
    unitLabels?: string[]
    landingCell?: GridPoint | null
    loadShoreCell?: GridPoint | null
    loadCoastCell?: GridPoint | null
  } | null
  phase?: string
  population?: number
  populationMax?: number
  threatenedTargets?: Map<string, ThreatTargetMemory>
  views: VisionGridLike
}
type ThreatMemory = {
  instance?: { label?: string } | null
  label?: string
  lastSeenAt?: number
  i?: number
  j?: number
  hitPoints?: number
  totalHitPoints?: number
}
type ThreatTargetMemory = {
  attacker?: { label?: string } | null
  attackerFamily?: string | null
  attackerType?: string | null
  count?: number
  lastSeenAt?: number
  target?: { label?: string } | null
}
type SerializableContext = GameContextLike & {
  players?: SerializablePlayer[]
}

function cameraData(camera?: { x?: number; y?: number } | null) {
  return {
    x: camera?.x ?? 0,
    y: camera?.y ?? 0,
  }
}

function pathData(path: GridPoint[] = []) {
  return path.map(({ i, j }) => ({ i, j }))
}

function destinationData(dest?: Destination | null) {
  if (!dest) return dest
  return {
    i: dest.i,
    j: dest.j,
    x: dest.x,
    y: dest.y,
    label: dest.label,
  }
}

function referenceData(dest?: Destination | null): SaveReference | null | undefined {
  if (!dest) return dest
  return [dest.i ?? 0, dest.j ?? 0, dest.label]
}

function resourceData(resource: SerializableEntity): SaveEntityState {
  return {
    ...filterObject(resource, ['label', 'i', 'j', 'type', 'isDead', 'quantity', 'isDestroyed', 'size', 'hitPoints']),
    textureName: (resource.textureName || '').split('.')[0],
  }
}

function animalData(animal: SerializableEntity): SaveEntityState {
  return {
    ...filterObject(animal, [
      'ambientWalkAt',
      'ambientCheckOriginMs',
      'label',
      'type',
      'i',
      'j',
      'x',
      'y',
      'z',
      'hitPoints',
      'path',
      'work',
      'realDest',
      'zIndex',
      'degree',
      'action',
      'direction',
      'currentSheet',
      'size',
      'inactif',
      'isDead',
      'isDestroyed',
      'quantity',
      'isFleeing',
    ]),
    currentFrame: animal.sprite?.currentFrame,
    loop: animal.sprite?.loop,
    dest: referenceData(animal.dest),
    previousDest: referenceData(animal.previousDest),
    path: pathData(animal.path),
    realDest: destinationData(animal.realDest),
  }
}

function unitData(unit: SerializableEntity): SaveEntityState {
  return {
    ...filterObject(unit, [
      'label',
      'assault',
      'type',
      'i',
      'j',
      'x',
      'y',
      'z',
      'hitPoints',
      'path',
      'work',
      'previousWork',
      'realDest',
      'degree',
      'action',
      'loading',
      'loadingType',
      'direction',
      'currentSheet',
      'size',
      'inactif',
      'isDead',
      'isDestroyed',
      'assetCiv',
      'assetAge',
    ]),
    loadedInTransport: unit.loadedInTransport?.label,
    currentFrame: unit.sprite?.currentFrame,
    loop: unit.sprite?.loop,
    dest: unit.targetMemory
      ? [unit.targetMemory.i, unit.targetMemory.j, unit.targetMemory.label]
      : referenceData(unit.dest),
    previousDest: unit.previousTargetMemory
      ? [unit.previousTargetMemory.i, unit.previousTargetMemory.j, unit.previousTargetMemory.label]
      : referenceData(unit.previousDest),
    targetMemory: unit.targetMemory ? { ...unit.targetMemory } : undefined,
    previousTargetMemory: unit.previousTargetMemory ? { ...unit.previousTargetMemory } : undefined,
    path: pathData(unit.path),
    realDest: destinationData(unit.realDest),
    buildQueue: unit.buildQueue?.length
      ? unit.buildQueue.map(target => target.label).filter((label): label is string => typeof label === 'string')
      : undefined,
    blockedGatherApproach: unit.blockedGatherApproach && {
      target: [
        unit.blockedGatherApproach.target.i,
        unit.blockedGatherApproach.target.j,
        unit.blockedGatherApproach.target.label,
      ],
      action: unit.blockedGatherApproach.action,
    },
  }
}

function buildingData(building: SerializableEntity): SaveEntityState {
  return {
    ...filterObject(building, [
      'label',
      'i',
      'j',
      'type',
      'queue',
      'technology',
      'loading',
      'isDead',
      'isDestroyed',
      'isBuilt',
      'hitPoints',
      'quantity',
      'rallyPoint',
      'assetCiv',
      'assetAge',
      'assetType',
    ]),
    isUsedBy: building.isUsedBy?.label,
  }
}

function playerData(player: SerializablePlayer) {
  const data: SavePlayerState = {
    ...filterObject(player, [
      'label',
      'age',
      'type',
      'wood',
      'food',
      'stone',
      'gold',
      'civ',
      'color',
      'difficulty',
      'team',
      'population',
      'populationMax',
      'technologies',
      'cellViewed',
      'isPlayed',
      'hasBuilt',
    ]),
    buildings: player.buildings.map(buildingData),
    units: player.units.map(unitData),
    corpses: player.corpses.map(unitData),
    views: player.views.toJSON(),
    selectedUnitLabels: player.selectedUnits?.length ? player.selectedUnits.map(unit => unit.label) : undefined,
    selectedUnitLabel: player.selectedUnit?.label,
    selectedBuildingLabel: player.selectedBuilding?.label,
    selectedOtherLabel: player.selectedOther?.label,
  }

  if (player.type === 'AI') {
    const savedAt = player.getNow?.() ?? 0
    const serializeMemory = (memory: ThreatMemory) => ({
      instance: memory.instance?.label || memory.label || null,
      lastSeenAgo: Math.max(0, savedAt - (memory.lastSeenAt ?? savedAt)),
      i: memory.i,
      j: memory.j,
      hitPoints: memory.hitPoints,
      totalHitPoints: memory.totalHitPoints,
    })

    data.aiState = {
      command: player.commander?.snapshot(),
      phase: player.phase,
      savedAt,
      lastAttackWaveAgo:
        typeof player.lastAttackWaveAt === 'number' && Number.isFinite(player.lastAttackWaveAt)
          ? Math.max(0, savedAt - player.lastAttackWaveAt)
          : null,
      enemyUnits: [...(player.enemyUnitMemory?.values?.() || [])].map(serializeMemory),
      enemyBuildings: [...(player.enemyBuildingMemory?.values?.() || [])].map(serializeMemory),
      navalOperation: player.navalOperation
        ? {
            stage: player.navalOperation.stage,
            startedAgo: Math.max(0, savedAt - (player.navalOperation.startedAt ?? savedAt)),
            targetLabel: player.navalOperation.targetLabel,
            transportLabel: player.navalOperation.transportLabel,
            unitLabels: player.navalOperation.unitLabels,
            landingCell: player.navalOperation.landingCell,
            loadShoreCell: player.navalOperation.loadShoreCell,
            loadCoastCell: player.navalOperation.loadCoastCell,
          }
        : null,
      threatenedTargets: [...(player.threatenedTargets?.values() || [])].map(threat => ({
        target: threat.target?.label || null,
        attacker: threat.attacker?.label || null,
        lastSeenAgo: Math.max(0, savedAt - (threat.lastSeenAt ?? savedAt)),
        count: threat.count ?? 0,
        attackerFamily: threat.attackerFamily ?? null,
        attackerType: threat.attackerType ?? null,
      })),
    }
  }

  return data
}

export function serializeGame(context: SerializableContext): SerializedSave {
  const world = {
    seed: context.map.seed,
    size: context.map.size,
    mapType: context.map.mapType || 'plain',
    positionsCount: context.map.positionsCount,
    pregeneratedBlueprintId: context.map.pregeneratedBlueprintId ?? null,
  }
  const data: SerializedSave = {
    version: 2,
    runtime: {
      elapsedMs: context.scheduler?.elapsedMs ?? 0,
    },
    camera: cameraData(context.controls.camera),
    world,
    config: {
      seed: context.map.seed,
      size: context.map.size,
      mapType: context.map.mapType || 'plain',
      instantMode: context.map.instantMode,
      allTechnologies: context.map.allTechnologies,
      startingAge: context.map.startingAge,
      revealEverything: context.map.revealEverything,
      revealTerrain: context.map.revealTerrain,
      startingResources: context.map.startingResources,
      resourceDensity: context.map.resourceDensity,
      difficulty: context.map.difficulty,
    },
    players: (context.players ?? []).map(playerData),
    resources: [...context.map.resources].map(resource => resourceData(resource as SerializableEntity)),
    animals: getGaiaAnimals(context.map.gaia)
      .filter(animal => !animal.isDestroyed)
      .map(animal => animalData(animal as SerializableEntity)),
  }

  return data
}
