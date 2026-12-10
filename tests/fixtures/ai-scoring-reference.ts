// Frozen scoring algorithms from e73fe48d7, for exact decision comparisons.
import { FAMILY_TYPES, UNIT_TYPES, WORK_TYPES } from '../constants'
import { BASE_TARGET_VALUE_BY_TYPE } from './config'

export class ReferenceMilitary {
  estimateLocalThreat(target: AIGridPosition): number {
    const freshUnits = this.ai.getEnemyMemories({ family: FAMILY_TYPES.unit, freshWithin: 20000 })
    const freshBuildings = this.ai.getEnemyMemories({ family: FAMILY_TYPES.building })
    let threat = 0

    for (const memory of freshUnits) {
      if (!memory.visible) continue
      const dist = Math.abs(memory.i - target.i) + Math.abs(memory.j - target.j)
      if (dist <= 8) threat += this.getCombatPower(memory.instance) * (1 - dist / 12)
    }
    for (const memory of freshBuildings) {
      const dist = Math.abs(memory.i - target.i) + Math.abs(memory.j - target.j)
      if (dist <= 8) {
        threat +=
          this.getCombatPower({
            ...memory.instance,
            hitPoints: memory.hitPoints,
            totalHitPoints: memory.totalHitPoints,
          } as AIEntityLike) *
          (1 - dist / 14)
      }
    }

    return Math.max(0, threat)
  }

  estimateTargetDefensePower(target: AIEntityLike | null): number {
    if (!target) return 0
    return this.getCombatPower(target) + this.estimateLocalThreat(target)
  }

  scoreEnemyTarget(memory: AIMemoryLike, armyCenter: AIGridPosition | null): number {
    const target = memory.instance
    if (!target || target.isDead || target.isDestroyed) return -Infinity

    const travelCost = armyCenter ? (Math.abs(memory.i - armyCenter.i) + Math.abs(memory.j - armyCenter.j)) / 4 : 0
    const freshnessPenalty = memory.visible ? 0 : Math.min(6, (this.ai.getNow() - memory.lastSeenAt) / 4000)
    const localThreat = this.estimateLocalThreat(memory) / 8
    const hpRatio = memory.totalHitPoints ? (memory.hitPoints || 0) / memory.totalHitPoints : 1
    const finishBonus = 1 - hpRatio
    const baseValue = BASE_TARGET_VALUE_BY_TYPE[target.type] || (target.family === FAMILY_TYPES.building ? 6 : 5)

    return baseValue + finishBonus * 3 - travelCost - localThreat - freshnessPenalty
  }

  getBestEnemyTarget(units: AIEntityLike[] = [], landOnly = false): AIEntityLike | null {
    const armyCenter = this.getArmyCenter(units)
    const home = this.ai.getHomeAnchor()
    const candidates = [
      ...this.ai.getEnemyMemories({ family: FAMILY_TYPES.unit, freshWithin: 45000 }),
      ...this.ai.getEnemyMemories({ family: FAMILY_TYPES.building }),
    ].filter(
      (memory: AIMemoryLike) =>
        (memory.instance?.hitPoints || 0) > 0 &&
        (memory.visible || memory.family === FAMILY_TYPES.building) &&
        (!landOnly || !home || (this.strategy.areLandConnected?.(home, memory) ?? true))
    )

    if (candidates.length) {
      return (
        candidates
          .slice()
          .sort(
            (a: AIMemoryLike, b: AIMemoryLike) =>
              this.scoreEnemyTarget(b, armyCenter) - this.scoreEnemyTarget(a, armyCenter)
          )[0].instance || null
      )
    }

    return null
  }
}

export class ReferenceEconomy {
  getNearestDropDistance(source: AIEntityLike, dropSites: AIBuildingLike[]): number {
    if (!source || !dropSites.length) return 0
    return Math.min(...dropSites.map(site => Math.abs(source.i - site.i) + Math.abs(source.j - site.j)))
  }

  getFoodSourceScore(
    type: AIFoodSourceType,
    source: AIEntityLike,
    dropSites: AIBuildingLike[],
    slot: number = 0,
    hunterCount: number = 1
  ): number {
    const rates = (this.ai.config?.units?.[UNIT_TYPES.villager]?.gatheringRate || {}) as Record<
      string,
      number | undefined
    >
    const workByType: Record<AIFoodSourceType, string> = {
      berry: WORK_TYPES.forager,
      carcass: WORK_TYPES.hunter,
      fish: WORK_TYPES.fisher,
      farm: WORK_TYPES.farmer,
      hunt: WORK_TYPES.hunter,
    }
    const fallbackRates: Record<AIFoodSourceType, number> = {
      berry: 0.45,
      carcass: 0.4725,
      fish: 0.6,
      farm: 0.45,
      hunt: 0.4725,
    }
    const rate = Number(rates[workByType[type]] || fallbackRates[type])
    const quantity = Math.max(0, source.quantity ?? source.totalQuantity ?? 0)
    const quantityFactor = 0.55 + Math.min(quantity / 150, 1) * 0.45
    const distance = this.getNearestDropDistance(source, dropSites)
    const travelPenalty = 1 + distance / (type === 'farm' ? 20 : 14)
    const saturationPenalty = 1 + slot * (type === 'berry' || type === 'carcass' ? 0.25 : 0.12)
    const killPenalty = type === 'hunt' ? 1 + (source.hitPoints || 0) / Math.max(4 * hunterCount, 1) / 12 : 1
    const renewableBonus = type === 'farm' ? 1.08 : 1
    return (rate * quantityFactor * renewableBonus) / (travelPenalty * saturationPenalty * killPenalty)
  }

  getFoodWorkerTargets(
    maxWorkers: number,
    sources: AIFoodSources,
    currentCounts: AIFoodWorkerCounts
  ): AIFoodWorkerCounts {
    const opportunities: FoodOpportunity[] = []
    const retainedSlots: AIFoodWorkerCounts = { ...currentCounts }
    const addSlots = (
      type: AIFoodSourceType,
      source: AIEntityLike,
      count: number,
      dropSites: AIBuildingLike[],
      hunterCount: number = 1
    ) => {
      for (let slot = 0; slot < count; slot++) {
        const retentionBonus = retainedSlots[type] > 0 ? 1.08 : 1
        retainedSlots[type] = Math.max(0, (retainedSlots[type] || 0) - 1)
        opportunities.push({
          type,
          score: this.getFoodSourceScore(type, source, dropSites, slot, hunterCount) * retentionBonus,
        })
      }
    }

    for (const carcass of sources.carcasses) {
      addSlots('carcass', carcass, Math.min(3, Math.max(1, Math.ceil((carcass.quantity || 0) / 75))), sources.meatDrops)
    }
    for (const bush of sources.berries) addSlots('berry', bush, 2, sources.plantDrops)
    for (const farm of sources.farms) addSlots('farm', farm, 1, sources.plantDrops)
    for (const fish of sources.fish) addSlots('fish', fish, 1, sources.meatDrops)
    for (const animal of sources.animals) {
      if (animal.type === 'Elephant') continue
      const hunters =
        (animal.totalHitPoints || 0) >= 20 ? Math.min(4, Math.max(1, Math.ceil((animal.hitPoints || 0) / 4))) : 1
      addSlots('hunt', animal, hunters, sources.meatDrops, hunters)
    }

    opportunities.sort((a, b) => b.score - a.score)
    const targets: AIFoodWorkerCounts = { berry: 0, carcass: 0, farm: 0, fish: 0, hunt: 0 }
    for (const opportunity of opportunities.slice(0, maxWorkers)) targets[opportunity.type]++
    return targets
  }
}
