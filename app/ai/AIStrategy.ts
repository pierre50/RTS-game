import { GridTraversal } from '../lib/grid/Traversal'
import { ACTION_TYPES, BUILDING_TYPES, FAMILY_TYPES, UNIT_TYPES, WORK_TYPES } from '../constants'
import { canAfford, canPlaceBuildingAt, getPositionInGridAroundInstance, instancesDistance } from '../lib'
import { AIMilitary } from './AIMilitary'
import {
  AGE_UP_BUFFERS,
  AI_DIFFICULTIES,
  MAX_ARCHER_BY_AGE,
  MAX_BUILDING_BY_AGE,
  MAX_CAVALRY_BY_AGE,
  MAX_HOPLITE_BY_AGE,
  MAX_INFANTRY_BY_AGE,
  MAX_VILLAGER_PER_AGE,
  NEXT_AGE,
  TECH_PRIORITY_BY_BUILDING,
  VILLAGE_TARGET_PERCENTAGE_BY_AGE,
} from './config'
import { ARCHER_TECH_UPGRADES, INFANTRY_TECH_UPGRADES, getBestUnitFromTechs } from './unitGroups'
import type { RuntimeCell } from '../types/map'
import type { UnitCreationExtra } from '../types/entities'
import type {
  AIAge,
  AIBuildingLike,
  AIDifficultyConfig,
  AIDockOpportunity,
  AIEntityConfig,
  AIEntityLike,
  AIGridPosition,
  AILandAccessDiagnostic,
  AINavalOpportunity,
  AIResourceAmount,
  AIResourceName,
  AIStrategyPlayerLike,
  AIStrategySnapshot,
  AITechCondition,
} from './types'

type AgeMap<T> = Record<AIAge, T>
type NextAgeMap = Partial<Record<1 | 2 | 3, string>>
type BuildingListByType = Record<string, AIBuildingLike[]>
type MilitaryOptions = Parameters<AIMilitary['handleActions']>[0]
type MilitaryActionsResult = ReturnType<AIMilitary['handleActions']>
type ResourceLedger = Record<string, number | undefined>

const RESOURCE_NAMES: AIResourceName[] = ['wood', 'food', 'gold', 'stone']

function resourceEntries(cost: AIResourceAmount = {}): [AIResourceName, number][] {
  return RESOURCE_NAMES.map(resource => [resource, cost[resource]] as [AIResourceName, number | undefined]).filter(
    (entry): entry is [AIResourceName, number] => typeof entry[1] === 'number'
  )
}

function asResourceLedger(player: AIStrategyPlayerLike): ResourceLedger {
  return {
    wood: player.wood,
    food: player.food,
    gold: player.gold,
    stone: player.stone,
  }
}

const NAVAL_MIN_WATER_CLUSTER_CELLS = 36
const NAVAL_STRONG_WATER_CLUSTER_CELLS = 64
const NAVAL_WATER_CLUSTER_SCAN_CAP = 80
const NAVAL_WATER_REACHABILITY_SCAN_CAP = NAVAL_WATER_CLUSTER_SCAN_CAP * 4
const NAVAL_MIN_FISH_FOR_DOCK = 2
const NAVAL_DOCK_SEARCH_RADIUS = 18
const NAVAL_MAX_FISHING_BOATS = 6
const NAVAL_DOCK_FISH_RADIUS = 28
const NAVAL_TRANSPORT_MIN_ARMY = 4

export class AIStrategy {
  private traversal = new GridTraversal<RuntimeCell>()
  private landGrid?: RuntimeCell[][]
  private landAccessCache = new Map<string, AILandAccessDiagnostic>()
  ai: AIStrategyPlayerLike
  difficulty: string
  difficultyConfig: AIDifficultyConfig
  nextAge: NextAgeMap
  maxVillagerPerAge: AgeMap<number>
  villageTargetPercentageByAge: AgeMap<Record<keyof AIResourceAmount, number>>
  maxBuildingByAge: AgeMap<Record<string, number>>
  maxInfantryByAge: AgeMap<number>
  maxArcherByAge: AgeMap<number>
  maxCavalryByAge: AgeMap<number>
  maxHopliteByAge: AgeMap<number>
  techPriorityByBuilding: Record<string, string[]>
  military: AIMilitary

  constructor(ai: AIStrategyPlayerLike, difficulty: string = 'medium') {
    this.ai = ai
    this.difficulty = difficulty
    this.difficultyConfig =
      (AI_DIFFICULTIES as Record<string, AIDifficultyConfig>)[difficulty] || AI_DIFFICULTIES.medium
    this.nextAge = NEXT_AGE
    this.maxVillagerPerAge = MAX_VILLAGER_PER_AGE
    this.villageTargetPercentageByAge = VILLAGE_TARGET_PERCENTAGE_BY_AGE
    this.maxBuildingByAge = MAX_BUILDING_BY_AGE
    // Compute the difficulty caps once; production keeps using the existing age tables.
    const scaleArmyCaps = (caps: AgeMap<number>): AgeMap<number> =>
      Object.fromEntries(
        Object.entries(caps).map(([age, cap]) => [age, Math.floor(cap * this.difficultyConfig.armyCapMultiplier)])
      ) as AgeMap<number>
    this.maxInfantryByAge = scaleArmyCaps(MAX_INFANTRY_BY_AGE)
    this.maxArcherByAge = scaleArmyCaps(MAX_ARCHER_BY_AGE)
    this.maxCavalryByAge = scaleArmyCaps(MAX_CAVALRY_BY_AGE)
    this.maxHopliteByAge = scaleArmyCaps(MAX_HOPLITE_BY_AGE)
    this.techPriorityByBuilding = TECH_PRIORITY_BY_BUILDING
    this.military = new AIMilitary(ai, this)
  }

  applyConfig(target: AIStrategyPlayerLike): void {
    target.difficultyConfig = this.difficultyConfig
    target.nextAge = this.nextAge
    target.maxVillagerPerAge = this.maxVillagerPerAge
    target.villageTargetPercentageByAge = this.villageTargetPercentageByAge
    target.maxBuildingByAge = this.maxBuildingByAge
    target.maxInfantryByAge = this.maxInfantryByAge
    target.maxArcherByAge = this.maxArcherByAge
    target.maxCavalryByAge = this.maxCavalryByAge
    target.maxHopliteByAge = this.maxHopliteByAge
    target.techPriorityByBuilding = this.techPriorityByBuilding
  }

  canResearchTech(techKey: string): boolean {
    const { ai } = this
    const tech = ai.techs[techKey]
    if (!tech) return false
    if (!tech.conditions) return true
    return tech.conditions.every((cond: AITechCondition) => {
      if (cond.key === 'age') {
        const ageValue = typeof cond.value === 'number' ? cond.value : Number(cond.value)
        if (cond.op === '>=') return ai.age >= ageValue
        if (cond.op === '=') return ai.age === ageValue
      }
      if (cond.key === 'technologies') {
        const technology = String(cond.value)
        if (cond.op === 'includes') return ai.technologies.includes(technology)
        if (cond.op === 'notincludes') return !ai.technologies.includes(technology)
      }
      return true
    })
  }

  getBestInfantryUnit(): string {
    return getBestUnitFromTechs(this.ai.technologies, INFANTRY_TECH_UPGRADES, 'Clubman')
  }

  getBestArcherUnit(): string {
    return getBestUnitFromTechs(this.ai.technologies, ARCHER_TECH_UPGRADES, 'Bowman')
  }

  updatePhase(villagersCount: number, militaryCount: number, militaryPower: number = 0): string {
    const { ai, difficultyConfig } = this
    const attackPowerThreshold = this.military.getDesiredAttackPower()
    const fallbackPowerThreshold = attackPowerThreshold * 0.4
    if (ai.phase === 'economy' && villagersCount >= difficultyConfig.econToMilVillagers) {
      ai.phase = 'military_build'
      return 'military_build'
    }
    if (ai.phase === 'military_build' && villagersCount < Math.floor(difficultyConfig.econToMilVillagers * 0.6)) {
      ai.phase = 'economy'
      return 'economy'
    }
    if (
      ai.phase === 'military_build' &&
      militaryCount >= Math.max(2, Math.ceil(difficultyConfig.attackThreshold * 0.5)) &&
      militaryPower >= attackPowerThreshold
    ) {
      ai.phase = 'attack'
      return 'attack'
    }
    if (
      ai.phase === 'attack' &&
      (militaryCount < Math.ceil(difficultyConfig.attackThreshold * 0.4) || militaryPower < fallbackPowerThreshold)
    ) {
      ai.phase = 'military_build'
      return 'military_build'
    }
    return ai.phase
  }

  handleMilitaryActions(options: MilitaryOptions): MilitaryActionsResult {
    return this.military.handleActions(options)
  }

  isTechnologyInProgress(technologyType: string, buildingList: AIBuildingLike[] = []): boolean {
    return buildingList.some(
      (building: AIBuildingLike) =>
        building && !building.isDead && !building.isDestroyed && building.technology?.type === technologyType
    )
  }

  getTrainingLoad(buildings: AIBuildingLike[] = []): number {
    return buildings.reduce((total: number, building: AIBuildingLike) => {
      if (!building || building.isDead || building.isDestroyed) return total
      return total + (building.queue?.length || 0) + (building.loading != null ? 1 : 0)
    }, 0)
  }

  getDesiredBarracksCount(snapshot: Partial<AIStrategySnapshot> | null = null): number {
    const { ai, difficultyConfig } = this
    const barracks: AIBuildingLike[] =
      snapshot?.barracks || ai.buildings.filter((building: AIBuildingLike) => building.type === BUILDING_TYPES.barracks)
    const archeryRanges: AIBuildingLike[] =
      snapshot?.archeryRanges ||
      ai.buildings.filter((building: AIBuildingLike) => building.type === BUILDING_TYPES.archeryRange)
    const stables: AIBuildingLike[] =
      snapshot?.stables || ai.buildings.filter((building: AIBuildingLike) => building.type === BUILDING_TYPES.stable)
    const academies: AIBuildingLike[] =
      snapshot?.academies || ai.buildings.filter((building: AIBuildingLike) => building.type === BUILDING_TYPES.academy)
    const builtBarracks = barracks.filter(
      (building: AIBuildingLike) => building.isBuilt && !building.isDead && !building.isDestroyed
    )
    const totalMilitary =
      (snapshot?.infantry?.length || 0) +
      (snapshot?.archers?.length || 0) +
      (snapshot?.cavalry?.length || 0) +
      (snapshot?.hoplites?.length || 0)
    const militaryProductionBuildings =
      archeryRanges.filter((building: AIBuildingLike) => building.isBuilt && !building.isDead && !building.isDestroyed)
        .length +
      stables.filter((building: AIBuildingLike) => building.isBuilt && !building.isDead && !building.isDestroyed)
        .length +
      academies.filter((building: AIBuildingLike) => building.isBuilt && !building.isDead && !building.isDestroyed)
        .length

    let desired = ai.phase !== 'economy' ? 1 : 0

    if (
      ai.age >= 2 &&
      ai.phase !== 'economy' &&
      (totalMilitary >= Math.max(8, difficultyConfig.attackThreshold * 2) ||
        this.getTrainingLoad(builtBarracks) >= Math.max(2, builtBarracks.length * 2))
    ) {
      desired = 2
    }

    if (
      ai.age >= 3 &&
      ai.phase === 'attack' &&
      totalMilitary >= Math.max(12, difficultyConfig.attackThreshold * 3) &&
      this.getTrainingLoad(builtBarracks) >= Math.max(3, builtBarracks.length * 2) &&
      militaryProductionBuildings >= 2
    ) {
      desired = 3
    }

    return desired
  }

  getEconomicDemand(): AIResourceAmount {
    const { ai } = this
    const demand: Record<keyof AIResourceAmount, number> = { food: 0, wood: 0, gold: 0, stone: 0 }
    const plannedCosts: AIResourceAmount = { ...this.getNextAgePlan()?.budget }
    const technology = this.getPlannedTechnology()
    for (const [resource, amount] of resourceEntries(technology?.cost)) {
      plannedCosts[resource] = (plannedCosts[resource] || 0) + amount
    }
    const towers = this.getLivingBuildings(BUILDING_TYPES.watchTower).length
    const missingTowers = Math.max(0, this.getDesiredTowerCount() - towers)
    plannedCosts.stone =
      (plannedCosts.stone || 0) + missingTowers * (ai.config.buildings[BUILDING_TYPES.watchTower]?.cost?.stone || 0)
    for (const [resource, amount] of resourceEntries(plannedCosts)) {
      demand[resource] = Math.max(0, amount - ai[resource])
    }

    for (const type of [BUILDING_TYPES.granary, BUILDING_TYPES.storagePit]) {
      if (ai.age >= 1 && !this.getLivingBuildings(type).length) {
        demand.wood += ai.config.buildings[type]?.cost?.wood || 0
      }
    }

    if (ai.population + 2 > ai.populationMax) {
      demand.wood += ai.config.buildings[BUILDING_TYPES.house]?.cost?.wood || 0
    }
    const currentBarracks = ai.buildings.filter(
      (building: AIBuildingLike) =>
        building.type === BUILDING_TYPES.barracks && !building.isDead && !building.isDestroyed
    ).length
    const desiredBarracks = this.getDesiredBarracksCount()
    if (ai.phase !== 'economy' && currentBarracks < desiredBarracks) {
      demand.wood +=
        (ai.config.buildings[BUILDING_TYPES.barracks]?.cost?.wood || 0) * (desiredBarracks - currentBarracks)
    }
    if (!ai.buildings.some((building: AIBuildingLike) => building.type === BUILDING_TYPES.market)) {
      demand.wood += ai.config.buildings[BUILDING_TYPES.market]?.cost?.wood || 0
    }
    if (this.shouldBuildDock(this.getNavalOpportunity())) {
      demand.wood += ai.config.buildings[BUILDING_TYPES.dock]?.cost?.wood || 0
    }

    return demand
  }

  getAgeUpReserve(): AIResourceAmount {
    if (!this.isReadyToSaveForAge()) return {}
    return this.getNextAgePlan()?.budget || {}
  }

  getLivingBuildings(type: string): AIBuildingLike[] {
    return (this.ai.buildings || []).filter(
      building => building.type === type && !building.isDead && !building.isDestroyed
    )
  }

  getNextAgePlan(): { type: string; budget: AIResourceAmount } | null {
    const nextAge = (this.ai.age + 1) as 1 | 2 | 3
    const type = this.nextAge[nextAge]
    const cost = type && this.ai.techs?.[type]?.cost
    if (!type || !cost || this.isTechnologyInProgress(type, this.getLivingBuildings(BUILDING_TYPES.townCenter)))
      return null
    const buffer = AGE_UP_BUFFERS[nextAge] || {}
    const budget = { ...cost }
    for (const [resource, amount] of resourceEntries(buffer)) budget[resource] = (budget[resource] || 0) + amount
    return { type, budget }
  }

  isReadyToSaveForAge(): boolean {
    if (this.ai.commander?.state.level === 'emergency') return false
    const villagers = this.ai.getLivingUnitsByType?.(UNIT_TYPES.villager).length || 0
    const maxVillagers = Math.floor(this.maxVillagerPerAge[this.ai.age] * this.difficultyConfig.popCapMultiplier)
    return villagers >= Math.floor(maxVillagers * 0.8)
  }

  getDesiredTowerCount(): number {
    return this.maxBuildingByAge[this.ai.age]?.[BUILDING_TYPES.watchTower] || 0
  }

  getPlannedTechnology(): { type: string; buildings: AIBuildingLike[]; cost: AIResourceAmount } | null {
    if (this.ai.commander?.state.level === 'emergency') return null
    if ((this.ai.getLivingUnitsByType?.(UNIT_TYPES.villager).length || 0) < 8) return null
    for (const [buildingType, techList] of Object.entries(this.techPriorityByBuilding)) {
      const buildings = this.getLivingBuildings(buildingType).filter(
        building => building.isBuilt && !building.technology
      )
      if (!buildings.length) continue
      for (const type of techList) {
        if (this.ai.technologies.includes(type) || !this.canResearchTech(type)) continue
        if (this.isTechnologyInProgress(type, this.getLivingBuildings(buildingType))) continue
        // Build the first tower before spending stone on its upgrades.
        if (
          buildingType === BUILDING_TYPES.granary &&
          type !== 'ResearchWatchTower' &&
          !this.getLivingBuildings(BUILDING_TYPES.watchTower).some(tower => tower.isBuilt)
        )
          continue
        return { type, buildings, cost: this.ai.techs[type].cost || {} }
      }
    }
    return null
  }

  getSpendingReserve(): AIResourceAmount {
    const reserve = { ...this.getAgeUpReserve() }
    const technology = this.getPlannedTechnology()
    if (technology) {
      const foodBuffer = Math.max(0, 50 - (reserve.food || 0))
      for (const [resource, amount] of resourceEntries(technology.cost))
        reserve[resource] = (reserve[resource] || 0) + amount
      reserve.food = (reserve.food || 0) + foodBuffer
    }
    return reserve
  }

  canSpendWithReserve(cost: AIResourceAmount, reserve: AIResourceAmount = {}): boolean {
    const { ai } = this
    return resourceEntries(cost).every(([resource, amount]) => ai[resource] - amount >= (reserve[resource] || 0))
  }

  buyUnits(
    currentCount: number,
    maxCount: number,
    buildingList: AIBuildingLike[],
    unitType: string,
    extra: UnitCreationExtra | undefined,
    reserve: AIResourceAmount = {},
    debug: boolean = false
  ): number {
    const unitsNeeded = maxCount - currentCount
    let unitsBought = 0
    if (unitsNeeded <= 0) return 0
    const unitCost = this.ai.config.units[unitType]?.cost || {}
    for (const building of buildingList) {
      if (unitsBought >= unitsNeeded) break
      if (
        building &&
        (building.queue?.length || 0) < 2 &&
        this.canSpendWithReserve(unitCost, reserve) &&
        building.buyUnit?.(unitType, false, false, extra)
      ) {
        unitsBought++
        if (debug) console.log(`Buying ${unitType} from ${building.type}, Total Bought: ${unitsBought}`)
      }
    }
    return unitsBought
  }

  isWaterCell(cell?: RuntimeCell | null): cell is RuntimeCell {
    return !!cell && cell.category === 'Water' && !cell.border
  }

  isOpenWaterCell(cell?: RuntimeCell | null): cell is RuntimeCell {
    return this.isWaterCell(cell) && !cell.solid
  }

  getWaterClusterSize(
    startCell: RuntimeCell | undefined,
    grid: RuntimeCell[][],
    cap: number = NAVAL_WATER_CLUSTER_SCAN_CAP
  ): number {
    if (!this.isWaterCell(startCell)) return 0

    return this.traversal.search(grid, startCell, cap, cell => this.isWaterCell(cell)).visited
  }

  getDockPlacementConfig(): AIEntityConfig & { type: string } {
    return { ...this.ai.config.buildings[BUILDING_TYPES.dock], type: BUILDING_TYPES.dock }
  }

  getCoastalDockOpportunity(requireTransportRoute = false): AIDockOpportunity {
    const { ai } = this
    const map = ai.context.map
    const anchor = typeof ai.getHomeAnchor === 'function' ? ai.getHomeAnchor() : null
    if (!anchor || ai.age < 1) return { position: null, waterClusterSize: 0 }

    const dockConfig = this.getDockPlacementConfig()
    let best: AIDockOpportunity | null = null
    let bestScore = Infinity

    for (let distance = 1; distance <= map.size; distance++) {
      let foundAtDistance = false
      for (let di = -distance; di <= distance; di++) {
        const i = anchor.i + di
        const row = map.grid[i]
        if (!row) continue
        const djMax = distance - Math.abs(di)
        for (const dj of djMax === 0 ? [0] : [-djMax, djMax]) {
          const j = anchor.j + dj
          if (!row[j] || !canPlaceBuildingAt(map.grid, i, j, dockConfig)) continue
          const cell = row[j]
          const waterClusterSize = this.getWaterClusterSize(cell, map.grid)
          if (waterClusterSize < NAVAL_STRONG_WATER_CLUSTER_CELLS) continue
          if (requireTransportRoute && !this.hasUsableTransportDock(cell)) continue
          foundAtDistance = true
          const score = distance - waterClusterSize * 0.05
          if (score < bestScore) {
            bestScore = score
            best = { position: cell, waterClusterSize }
          }
        }
      }
      if (foundAtDistance) break
    }

    return best || { position: null, waterClusterSize: 0 }
  }

  isLandPassable(cell?: RuntimeCell | null): cell is RuntimeCell {
    return !!cell && cell.category !== 'Water' && !cell.waterBorder && !cell.border
  }

  getLandAccessDiagnostic(a: AIGridPosition | null, b: AIGridPosition | null): AILandAccessDiagnostic {
    const { map } = this.ai.context
    if (!a || !b) {
      return { reachable: true, reason: 'missing_target', distance: 0, visited: 0 }
    }
    const start = map.grid[Math.round(a.i)]?.[Math.round(a.j)]
    const goal = map.grid[Math.round(b.i)]?.[Math.round(b.j)]
    if (!this.isLandPassable(start) || !this.isLandPassable(goal)) {
      return { reachable: false, reason: 'invalid_land_anchor', distance: Infinity, visited: 0 }
    }

    // Connectivity uses immutable terrain only (not units or buildings). Cache
    // routes so strategic knowledge of many settlements does not multiply BFS.
    if (this.landGrid !== map.grid) {
      this.landGrid = map.grid
      this.landAccessCache.clear()
    }
    const key = `${start.i},${start.j}:${goal.i},${goal.j}`
    const cached = this.landAccessCache.get(key)
    if (cached) return cached

    const maxVisited = (map.size + 1) ** 2
    const result = this.traversal.search(map.grid, start, maxVisited, cell => this.isLandPassable(cell), goal)
    const diagnostic: AILandAccessDiagnostic = {
      reachable: result.found,
      reason: result.found ? 'land_path' : result.visited >= maxVisited ? 'land_search_cap' : 'no_land_path',
      distance: result.distance,
      visited: result.visited,
    }
    if (this.landAccessCache.size >= 256) this.landAccessCache.clear()
    this.landAccessCache.set(key, diagnostic)
    return diagnostic
  }

  areLandConnected(a: AIGridPosition, b: AIGridPosition): boolean {
    return this.getLandAccessDiagnostic(a, b).reachable
  }

  getPrimaryEnemyAnchor(): AIGridPosition | null {
    const buildings = this.getKnownEnemyBuildings()
    return buildings.find(memory => memory.type === BUILDING_TYPES.townCenter) || buildings[0] || null
  }

  needsNavalTransport(militaryCount: number = 0): boolean {
    const { ai } = this
    if (ai.age < 1 || militaryCount < NAVAL_TRANSPORT_MIN_ARMY) return false
    const home = ai.getHomeAnchor()
    if (!home) return false
    const knownBuildings = this.getKnownEnemyBuildings()
    if (!knownBuildings.length) return false
    const diagnostics = knownBuildings.map(memory => this.getLandAccessDiagnostic(home, memory))
    ai.lastNavalConnectivity = diagnostics.find(diagnostic => !diagnostic.reachable) || diagnostics[0]
    return diagnostics.every(diagnostic => !diagnostic.reachable)
  }

  hasLandingRoomNear(target: AIGridPosition): boolean {
    const { grid } = this.ai.context.map
    const radius = 18
    const minI = Math.max(0, target.i - radius)
    const maxI = Math.min(this.ai.context.map.size - 1, target.i + radius)
    const minJ = Math.max(0, target.j - radius)
    const maxJ = Math.min(this.ai.context.map.size - 1, target.j + radius)

    for (let i = minI; i <= maxI; i++) {
      for (let j = minJ; j <= maxJ; j++) {
        const cell = grid[i]?.[j]
        if (!cell?.waterBorder || cell.solid || cell.border) continue
        const landNeighbors = [grid[i - 1]?.[j], grid[i + 1]?.[j], grid[i]?.[j - 1], grid[i]?.[j + 1]]
        if (landNeighbors.some(neighbor => this.isLandPassable(neighbor))) return true
      }
    }
    return false
  }

  isTransportDockUsable(dock: AIGridPosition, target: AIGridPosition): boolean {
    const start = this.ai.context.map.grid[dock.i]?.[dock.j]
    if (!this.isOpenWaterCell(start) || !this.hasLandingRoomNear(target)) return false

    const { grid } = this.ai.context.map
    const radius = 18
    const minI = Math.max(0, target.i - radius)
    const maxI = Math.min(this.ai.context.map.size - 1, target.i + radius)
    const minJ = Math.max(0, target.j - radius)
    const maxJ = Math.min(this.ai.context.map.size - 1, target.j + radius)
    const landingCells: AIGridPosition[] = []

    for (let i = minI; i <= maxI; i++) {
      for (let j = minJ; j <= maxJ; j++) {
        const cell = grid[i]?.[j]
        if (!cell?.waterBorder || cell.solid || cell.border) continue
        const landNeighbors = [grid[i - 1]?.[j], grid[i + 1]?.[j], grid[i]?.[j - 1], grid[i]?.[j + 1]]
        if (landNeighbors.some(neighbor => this.isLandPassable(neighbor))) landingCells.push(cell)
      }
    }

    return landingCells.some(cell => this.isReachableWaterTarget(dock, cell))
  }

  getPrimaryTransportTarget(): AIGridPosition | null {
    const home = this.ai.getHomeAnchor()
    if (!home) return null
    return this.getKnownEnemyBuildings().find(memory => !this.getLandAccessDiagnostic(home, memory).reachable) || null
  }

  getKnownEnemyBuildings() {
    const memories = this.ai.getEnemyMemories({ family: FAMILY_TYPES.building })
    const labels = new Set(memories.map(memory => memory.label || memory.instance?.label))
    return [...memories, ...(this.ai.commander?.knownBuildings() || []).filter(memory => !labels.has(memory.label))]
  }

  hasUsableTransportDock(
    dock: AIGridPosition,
    target: AIGridPosition | null = this.getPrimaryTransportTarget()
  ): boolean {
    return !!target && this.isTransportDockUsable(dock, target)
  }

  getNavalDebugInfo(): {
    land: AILandAccessDiagnostic
    needsTransport: boolean
    dock: AIGridPosition | null
    docks: number
    builtDocks: number
    fish: number
    scout: boolean
    desiredFishingBoats: number
    transports: number
    operationStage: string
    cargo: number
    failure: string | null
  } {
    const opportunity = this.getNavalOpportunity()
    const home = typeof this.ai.getHomeAnchor === 'function' ? this.ai.getHomeAnchor() : null
    const enemyAnchor = this.getPrimaryEnemyAnchor()
    const land = this.getLandAccessDiagnostic(home, enemyAnchor)
    const docks = this.getHealthyDocks()
    const builtDocks = docks.filter(dock => dock.isBuilt)
    const transports: AIEntityLike[] =
      typeof this.ai.getLivingUnitsByType === 'function' ? this.ai.getLivingUnitsByType(UNIT_TYPES.lightTransport) : []
    const operation = this.ai.navalOperation
    return {
      land,
      needsTransport: opportunity.needsTransport,
      dock: opportunity.dockPosition,
      docks: docks.length,
      builtDocks: builtDocks.length,
      fish: opportunity.fish.length,
      scout: opportunity.shouldScoutCoast,
      desiredFishingBoats: opportunity.desiredFishingBoats,
      transports: transports.length,
      operationStage: operation?.stage || 'none',
      cargo: operation?.transportLabel
        ? transports.find(transport => transport.label === operation.transportLabel)?.transportedUnits?.length || 0
        : 0,
      failure: this.ai.lastNavalOperationFailure || null,
    }
  }

  getNavalOpportunity(): AINavalOpportunity {
    const { ai } = this
    const grid = ai.context.map.grid
    const fish = [...ai.foundedFish]
      .filter(
        (node: AIEntityLike) =>
          node && (node.quantity || 0) > 0 && !node.isDead && !node.isDestroyed && ai.economy.isLocationSafe(node)
      )
      .map((node: AIEntityLike) => ({
        node,
        waterClusterSize: this.getWaterClusterSize(grid[node.i]?.[node.j], grid),
      }))
      .filter(candidate => candidate.waterClusterSize >= NAVAL_MIN_WATER_CLUSTER_CELLS)

    const maxWaterClusterSize = fish.reduce((max: number, candidate) => Math.max(max, candidate.waterClusterSize), 0)
    const coastalOpportunity = this.getCoastalDockOpportunity()
    const hasEnoughFish =
      fish.length >= NAVAL_MIN_FISH_FOR_DOCK ||
      (fish.length > 0 && maxWaterClusterSize >= NAVAL_STRONG_WATER_CLUSTER_CELLS)
    const militaryCount = (ai.units || []).filter(
      (unit: AIEntityLike) =>
        unit && unit.type !== UNIT_TYPES.villager && unit.category !== 'Boat' && (unit.hitPoints || 0) > 0
    ).length
    const transportNeeded = this.needsNavalTransport(militaryCount)
    const hasUsableDock = this.getHealthyDocks().some(dock => this.hasUsableTransportDock(dock))
    const transportDockOpportunity =
      transportNeeded && !hasUsableDock ? this.getCoastalDockOpportunity(true) : coastalOpportunity
    const needsTransport = transportNeeded
    const shouldScoutCoast = !hasEnoughFish && coastalOpportunity.waterClusterSize >= NAVAL_STRONG_WATER_CLUSTER_CELLS
    const desiredFishingBoats = hasEnoughFish
      ? Math.min(
          NAVAL_MAX_FISHING_BOATS,
          Math.max(1, Math.ceil(fish.length * 0.75), Math.floor(maxWaterClusterSize / 40))
        )
      : shouldScoutCoast
        ? 1
        : 0

    return {
      fish: fish.map(candidate => candidate.node),
      maxWaterClusterSize: Math.max(maxWaterClusterSize, coastalOpportunity.waterClusterSize),
      dockPosition: transportDockOpportunity.position || coastalOpportunity.position,
      shouldScoutCoast,
      needsTransport,
      desiredFishingBoats,
    }
  }

  getHealthyDocks(): AIBuildingLike[] {
    const docks = typeof this.ai.buildingsByTypes === 'function' ? this.ai.buildingsByTypes([BUILDING_TYPES.dock]) : []
    return docks.filter((building: AIBuildingLike) => building && !building.isDead && !building.isDestroyed)
  }

  getNearestDockDistance(instance: AIGridPosition, docks: AIBuildingLike[] = this.getHealthyDocks()): number {
    if (!instance || docks.length === 0) return Infinity
    return Math.min(...docks.map(dock => Math.abs(instance.i - dock.i) + Math.abs(instance.j - dock.j)))
  }

  isReachableWaterTarget(
    source: AIGridPosition,
    target: AIGridPosition,
    cap: number = NAVAL_WATER_REACHABILITY_SCAN_CAP
  ): boolean {
    const grid = this.ai.context.map.grid
    const startCell = grid[source.i]?.[source.j]
    const targetCell = grid[target.i]?.[target.j]
    if (!this.isWaterCell(startCell) || !this.isWaterCell(targetCell)) return false
    if (startCell === targetCell) return true

    return this.traversal.search(
      grid,
      startCell,
      cap,
      cell => this.isOpenWaterCell(cell) || cell === targetCell,
      targetCell,
      true
    ).found
  }

  getBestFishForBoat(
    boat: AIEntityLike,
    fishList: AIEntityLike[],
    docks: AIBuildingLike[] = this.getHealthyDocks()
  ): AIEntityLike | null {
    const reachableFish = fishList.filter(fish => this.isReachableWaterTarget(boat, fish))
    const candidates = reachableFish.length ? reachableFish : fishList
    if (!candidates.length) return null

    const localFish = candidates.filter(fish => this.getNearestDockDistance(fish, docks) <= NAVAL_DOCK_FISH_RADIUS)
    const preferredFish = localFish.length ? localFish : candidates
    let best: AIEntityLike | null = null
    let bestScore = Infinity

    for (const fish of preferredFish) {
      const boatDistance = Math.abs(boat.i - fish.i) + Math.abs(boat.j - fish.j)
      const dockDistance = this.getNearestDockDistance(fish, docks)
      const dockPenalty = Number.isFinite(dockDistance) ? dockDistance * 0.65 : 0
      const score = boatDistance + dockPenalty
      if (score < bestScore) {
        bestScore = score
        best = fish
      }
    }

    return best
  }

  shouldBuildDock(opportunity: AINavalOpportunity): boolean {
    if (!opportunity?.desiredFishingBoats && !opportunity?.needsTransport) return false
    if (this.getHealthyDocks().length === 0) return true
    if (!opportunity.needsTransport) return false
    if (this.getHealthyDocks().some(dock => this.hasUsableTransportDock(dock))) return false
    return !!opportunity.dockPosition && this.hasUsableTransportDock(opportunity.dockPosition)
  }

  findDockPosition(snapshot: AIStrategySnapshot, opportunity: AINavalOpportunity): RuntimeCell | AIGridPosition | null {
    const { ai } = this
    const { map } = snapshot
    if (!opportunity.fish.length && opportunity.dockPosition) {
      return !opportunity.needsTransport || this.hasUsableTransportDock(opportunity.dockPosition)
        ? opportunity.dockPosition
        : null
    }

    if (
      opportunity.needsTransport &&
      opportunity.dockPosition &&
      this.hasUsableTransportDock(opportunity.dockPosition)
    ) {
      return opportunity.dockPosition
    }

    const dockConfig = this.getDockPlacementConfig()
    const anchor = snapshot.towncenters[0] || ai.getHomeAnchor()
    const fishByDistance = [...opportunity.fish].sort((a: AIEntityLike, b: AIEntityLike) => {
      if (!anchor) return 0
      return instancesDistance(a, anchor) - instancesDistance(b, anchor)
    })
    let best: RuntimeCell | null = null
    let bestScore = Infinity

    for (const fish of fishByDistance) {
      const minI = Math.max(0, fish.i - NAVAL_DOCK_SEARCH_RADIUS)
      const maxI = Math.min(map.size - 1, fish.i + NAVAL_DOCK_SEARCH_RADIUS)
      const minJ = Math.max(0, fish.j - NAVAL_DOCK_SEARCH_RADIUS)
      const maxJ = Math.min(map.size - 1, fish.j + NAVAL_DOCK_SEARCH_RADIUS)

      for (let i = minI; i <= maxI; i++) {
        for (let j = minJ; j <= maxJ; j++) {
          if (!canPlaceBuildingAt(map.grid, i, j, dockConfig)) continue
          const cell = map.grid[i][j]
          const fishDistance = Math.abs(cell.i - fish.i) + Math.abs(cell.j - fish.j)
          const homeDistance = anchor ? Math.abs(cell.i - anchor.i) + Math.abs(cell.j - anchor.j) : 0
          const score = fishDistance + homeDistance * 0.25
          if (score < bestScore) {
            bestScore = score
            best = cell
          }
        }
      }
      if (best) break
    }

    return best
  }

  handleNavalActions(snapshot: AIStrategySnapshot, reserve: AIResourceAmount = {}, debug: boolean = false): number {
    const { ai } = this
    const opportunity = this.getNavalOpportunity()
    if (!opportunity.desiredFishingBoats && !opportunity.needsTransport) return 0

    let actions = 0
    const docks = this.getHealthyDocks()
    const builtDocks = docks.filter(dock => dock.isBuilt)

    if (this.shouldBuildDock(opportunity)) {
      const dockCost = ai.config.buildings[BUILDING_TYPES.dock]?.cost || {}
      const dockReserve = this.getSpendingReserve()
      const position = this.findDockPosition(snapshot, opportunity)
      if (
        position &&
        canAfford(asResourceLedger(ai), dockCost) &&
        this.canSpendWithReserve(dockCost, dockReserve) &&
        ai.buyBuilding(position.i, position.j, BUILDING_TYPES.dock)
      ) {
        actions++
        if (debug) console.log('Buying Dock for fishing at position:', position)
      }
    }

    const fishingBoats = ai.getLivingUnitsByType(UNIT_TYPES.fishingBoat)
    const fishingBoatLoad = this.getTrainingLoad(builtDocks)
    const maxFishingBoats = opportunity.fish.length
      ? Math.min(opportunity.desiredFishingBoats, opportunity.fish.length * 2)
      : opportunity.shouldScoutCoast
        ? 1
        : 0
    actions += this.buyUnits(
      fishingBoats.length + fishingBoatLoad,
      maxFishingBoats,
      builtDocks,
      UNIT_TYPES.fishingBoat,
      undefined,
      reserve,
      debug
    )

    const availableFish = opportunity.fish.filter(
      (fish: AIEntityLike) => (fish.quantity || 0) > 0 && ai.economy.isLocationSafe(fish)
    )
    const idleBoats = fishingBoats.filter((boat: AIEntityLike) => boat.inactif && boat.action !== ACTION_TYPES.delivery)
    for (const boat of idleBoats) {
      const fish = this.getBestFishForBoat(boat, availableFish, builtDocks)
      if (fish && boat.sendToFish?.(fish)) actions++
      else if (!fish && opportunity.shouldScoutCoast && boat.explore?.()) actions++
    }

    if (opportunity.needsTransport) {
      const transports = ai.getLivingUnitsByType(UNIT_TYPES.lightTransport)
      const transportDocks = builtDocks.filter(dock => this.hasUsableTransportDock(dock))
      const transportLoad = transportDocks.reduce((total: number, dock: AIBuildingLike) => {
        const queued = (dock.queue || []).filter((type: string) => type === UNIT_TYPES.lightTransport).length
        const loading = dock.loading != null && dock.queue?.[0] === UNIT_TYPES.lightTransport ? 1 : 0
        return total + queued + loading
      }, 0)
      if (transportDocks.length > 0) {
        actions += this.buyUnits(
          transports.length + transportLoad,
          1,
          transportDocks,
          UNIT_TYPES.lightTransport,
          undefined,
          reserve,
          debug
        )
      }
    }

    return actions
  }

  handleProductionActions(snapshot: AIStrategySnapshot, debug: boolean = false): number {
    const {
      villagers,
      maxVillagers,
      towncenters,
      infantry,
      maxInfantry,
      barracks,
      infantryUnit,
      archers,
      maxArcher,
      archeryRanges,
      archerUnit,
      cavalry,
      maxCavalry,
      stables,
      hoplites,
      maxHoplite,
      academies,
    } = snapshot

    let actions = 0
    const reserve = this.getSpendingReserve()
    const queued = (buildings: AIBuildingLike[]) =>
      buildings.reduce((sum, building) => sum + (building.queue?.length || 0), 0)

    actions += this.buyUnits(
      villagers.length + queued(towncenters),
      maxVillagers,
      towncenters,
      UNIT_TYPES.villager,
      undefined,
      reserve,
      debug
    )
    const production = [
      { kind: 'infantry', count: infantry.length, max: maxInfantry, buildings: barracks, type: infantryUnit },
      { kind: 'archers', count: archers.length, max: maxArcher, buildings: archeryRanges, type: archerUnit },
      { kind: 'cavalry', count: cavalry.length, max: maxCavalry, buildings: stables, type: 'Scout' },
    ]
    const preferred = this.ai.commander?.state.preferredUnit
    production.sort((a, b) => Number(b.kind === preferred) - Number(a.kind === preferred))
    for (const group of production)
      actions += this.buyUnits(
        group.count + queued(group.buildings),
        group.max,
        group.buildings,
        group.type,
        undefined,
        reserve,
        debug
      )
    actions += this.buyUnits(
      hoplites.length + queued(academies),
      maxHoplite,
      academies,
      'Hoplite',
      undefined,
      reserve,
      debug
    )
    actions += this.handleNavalActions(snapshot, reserve, debug)
    return actions
  }

  getViableBerryBushCount(): number {
    const { ai } = this
    const dropSites = ai.buildings.filter(
      (building: AIBuildingLike) =>
        [BUILDING_TYPES.townCenter, BUILDING_TYPES.granary].includes(building.type) &&
        building.isBuilt &&
        !building.isDead &&
        !building.isDestroyed
    )
    const homeAnchor = ai.getHomeAnchor()
    const MAX_BERRY_DROP_DIST = 14
    const MAX_BERRY_HOME_DIST = 30

    return [...ai.foundedBerrybushs].filter((bush: AIEntityLike) => {
      if (!bush || bush.isDead || (bush.quantity || 0) <= 0) return false
      if (dropSites.length > 0) {
        const nearDropSite = dropSites.some(
          (site: AIBuildingLike) => Math.abs(bush.i - site.i) + Math.abs(bush.j - site.j) <= MAX_BERRY_DROP_DIST
        )
        if (!nearDropSite) return false
      }
      if (!homeAnchor) return true
      return Math.abs(bush.i - homeAnchor.i) + Math.abs(bush.j - homeAnchor.j) <= MAX_BERRY_HOME_DIST
    }).length
  }

  shouldBuyFarm(snapshot: AIStrategySnapshot): boolean {
    const { ai } = this
    const { villagers, farms } = snapshot
    const builtFarms = farms.filter((farm: AIBuildingLike) => farm.isBuilt && !farm.isDead)
    const emptyBuiltFarms = builtFarms.filter((farm: AIBuildingLike) => !farm.isUsedBy)
    const occupiedBuiltFarms = builtFarms.length - emptyBuiltFarms.length
    const pendingFarms = farms.filter((farm: AIBuildingLike) => !farm.isBuilt && !farm.isDead).length
    const villagersOnFood = villagers.filter(
      (villager: AIEntityLike) =>
        !villager.isDead &&
        !villager.inactif &&
        [WORK_TYPES.forager, WORK_TYPES.hunter, WORK_TYPES.farmer, WORK_TYPES.fisher].includes(villager.work || '')
    ).length

    if (villagers.length < 8) return false
    if (pendingFarms > 0) return false
    if (emptyBuiltFarms.length >= Math.max(1, Math.ceil(villagers.length / 14))) return false
    if (villagersOnFood < Math.ceil(villagers.length * 0.4) && (ai.food < 300 || this.getEconomicDemand().food))
      return true

    const aliveAnimals = [...ai.foundedAnimals].filter((animal: AIEntityLike) => !animal.isDead).length
    const deadAnimals = [...ai.foundedDeadAnimals].filter(
      (animal: AIEntityLike) => !animal.isDestroyed && (animal.quantity || 0) > 0
    ).length
    const naturalFoodCapacity =
      this.getViableBerryBushCount() * 2 + aliveAnimals * 2 + deadAnimals + Math.min(ai.foundedFish.size, 3) * 2
    const naturalFoodUnderPressure =
      villagersOnFood > naturalFoodCapacity || naturalFoodCapacity < Math.max(4, Math.ceil(villagers.length * 0.35))
    const foodDemand = (this.getEconomicDemand().food || 0) > 0 || ai.food < 80
    const farmsNearlySaturated = builtFarms.length > 0 && occupiedBuiltFarms >= builtFarms.length - 1

    return naturalFoodUnderPressure && (foodDemand || farmsNearlySaturated)
  }

  buyBuildingIfNeeded(
    condition: boolean,
    buildingType: string,
    buildingsByType: BuildingListByType,
    positionCallback: () => AIGridPosition | null,
    reserve: AIResourceAmount = {},
    debug: boolean = false
  ): boolean {
    const { ai } = this
    const building = ai.config.buildings[buildingType]
    if (
      condition &&
      canAfford(asResourceLedger(ai), building.cost) &&
      this.canSpendWithReserve(building.cost || {}, reserve) &&
      ai.hasNotReachBuildingLimit(buildingType, buildingsByType[buildingType])
    ) {
      const pos = positionCallback()
      if (pos && ai.buyBuilding(pos.i, pos.j, buildingType)) {
        if (debug) console.log(`Buying building: ${buildingType} at position:`, pos)
        return true
      }
    }
    return false
  }

  handleBuildingActions(snapshot: AIStrategySnapshot, debug: boolean = false): number {
    const { ai } = this
    const {
      map,
      knownEnemyPositions,
      towncenters,
      houses,
      farms,
      barracks,
      granarys,
      storagepits,
      markets,
      governmentCenters,
      archeryRanges,
      stables,
      academies,
      watchTowers,
      notBuiltHouses,
    } = snapshot

    const anchor = towncenters[0] || ai.getHomeAnchor()
    if (!anchor) return 0

    const buildingsByType = {
      [BUILDING_TYPES.townCenter]: towncenters,
      [BUILDING_TYPES.house]: houses,
      [BUILDING_TYPES.farm]: farms,
      [BUILDING_TYPES.barracks]: barracks,
      [BUILDING_TYPES.granary]: granarys,
      [BUILDING_TYPES.storagePit]: storagepits,
      [BUILDING_TYPES.market]: markets,
      [BUILDING_TYPES.governmentCenter]: governmentCenters,
      [BUILDING_TYPES.archeryRange]: archeryRanges,
      [BUILDING_TYPES.stable]: stables,
      [BUILDING_TYPES.academy]: academies,
      [BUILDING_TYPES.watchTower]: watchTowers,
      [BUILDING_TYPES.dock]: ai.buildingsByTypes([BUILDING_TYPES.dock]),
    }

    const isEnemyFacing = (origin: AIGridPosition) => {
      const nearest = knownEnemyPositions
        .slice()
        .sort((a, b) => instancesDistance(origin, a) - instancesDistance(origin, b))[0]
      return (cell: AIGridPosition) =>
        !nearest || instancesDistance(cell, nearest) <= instancesDistance(origin, nearest)
    }
    const ageUpReserve = this.getSpendingReserve()
    const buy = (
      condition: boolean,
      buildingType: string,
      positionCallback: () => AIGridPosition | null,
      preserveAgeReserve: boolean = true
    ) =>
      this.buyBuildingIfNeeded(
        condition,
        buildingType,
        buildingsByType,
        positionCallback,
        preserveAgeReserve ? ageUpReserve : {},
        debug
      )

    let actions = 0
    const desiredBarracks = this.getDesiredBarracksCount(snapshot)

    if (!towncenters.length && snapshot.villagers.length) {
      if (
        buy(true, BUILDING_TYPES.townCenter, () => getPositionInGridAroundInstance(anchor, map.grid, [4, 18], 2), false)
      )
        actions++
      // Re-establish a drop site before spending the recovery budget elsewhere.
      return actions
    }

    if (
      buy(
        ai.population + 2 > ai.populationMax && !notBuiltHouses.length,
        BUILDING_TYPES.house,
        () => getPositionInGridAroundInstance(anchor, map.grid, [6, 10], 0),
        false
      )
    )
      actions++

    if (
      buy(ai.age >= 1 && granarys.length === 0, BUILDING_TYPES.granary, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [4, 12], 1)
      )
    )
      actions++

    if (
      buy(ai.age >= 1 && storagepits.length === 0, BUILDING_TYPES.storagePit, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [4, 12], 1)
      )
    )
      actions++

    if (
      buy(
        this.shouldBuyFarm(snapshot),
        BUILDING_TYPES.farm,
        () => {
          const buildings = [...granarys, ...towncenters]
          for (const building of buildings) {
            const position = getPositionInGridAroundInstance(
              building,
              map.grid,
              [2, 10],
              2,
              false,
              isEnemyFacing(building),
              false
            )
            if (position) return position
          }
          return null
        },
        false
      )
    )
      actions++

    if (
      buy(ai.phase !== 'economy' && barracks.length < desiredBarracks, BUILDING_TYPES.barracks, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [6, 20], 1, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(ai.age >= 1 && granarys.some(granary => granary.isBuilt) && markets.length === 0, BUILDING_TYPES.market, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [6, 20], 1, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(ai.age >= 2 && markets.some((m: AIBuildingLike) => m.isBuilt), BUILDING_TYPES.governmentCenter, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [8, 22], 1, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(
        ai.age >= 2 &&
          towncenters.length < 2 &&
          governmentCenters.some((gc: AIBuildingLike) => gc.isBuilt) &&
          ai.populationMax >= 24 &&
          ai.population >= 16,
        BUILDING_TYPES.townCenter,
        () => getPositionInGridAroundInstance(anchor, map.grid, [14, 30], 2, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(barracks.length > 0, BUILDING_TYPES.archeryRange, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [6, 20], 1, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(barracks.length > 0, BUILDING_TYPES.stable, () =>
        getPositionInGridAroundInstance(anchor, map.grid, [6, 20], 1, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(
        stables.some((s: AIBuildingLike) => s.isBuilt),
        BUILDING_TYPES.academy,
        () => getPositionInGridAroundInstance(anchor, map.grid, [6, 20], 1, false, isEnemyFacing(anchor))
      )
    )
      actions++

    if (
      buy(
        ai.technologies.includes('ResearchWatchTower') && watchTowers.length < this.getDesiredTowerCount(),
        BUILDING_TYPES.watchTower,
        () => getPositionInGridAroundInstance(anchor, map.grid, [6, 15], 2, false, isEnemyFacing(anchor))
      )
    )
      actions++

    return actions
  }

  buyTechnology(
    buildingList: AIBuildingLike[],
    technologyType: string,
    reserve: AIResourceAmount = {},
    debug: boolean = false
  ): number {
    const cost = this.ai.techs[technologyType]?.cost || {}
    if (!this.canSpendWithReserve(cost, reserve)) return 0
    for (const building of buildingList) {
      if (building && building.buyTechnology?.(technologyType)) {
        if (debug) console.log(`Buying ${technologyType} from ${building.type}`)
        return 1
      }
    }
    return 0
  }

  handleTechnologyActions(snapshot: AIStrategySnapshot, debug: boolean = false): number {
    let actions = 0
    const age = this.getNextAgePlan()
    if (age && this.isReadyToSaveForAge() && this.canSpendWithReserve(age.budget)) {
      actions += this.buyTechnology(snapshot.towncenters, age.type, {}, debug)
    }

    const technology = this.getPlannedTechnology()
    if (technology) {
      const reserve = this.getAgeUpReserve()
      reserve.food = Math.max(reserve.food || 0, 50)
      actions += this.buyTechnology(technology.buildings, technology.type, reserve, debug)
    }
    return actions
  }

  handleDevelopmentActions(snapshot: AIStrategySnapshot, debug: boolean = false): number {
    // Let idle production buildings start research before filling their queues again.
    let actions = this.handleTechnologyActions(snapshot, debug)
    actions += this.handleBuildingActions(snapshot, debug)
    actions += this.handleProductionActions(snapshot, debug)
    return actions
  }
}
