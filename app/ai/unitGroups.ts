import { UNIT_TYPES } from '../constants'
import type { AIEntityLike } from './types'

export const INFANTRY_TECH_UPGRADES = [
  ['LongSword', 'LongSwordsman'],
  ['BroadSword', 'BroadSwordsman'],
  ['ShortSword', 'ShortSwordsman'],
  ['BattleAxe', 'Axeman'],
]

export const ARCHER_TECH_UPGRADES = [
  ['CompositeBow', 'CompositeBowman'],
  ['ImprovedBow', 'ImprovedBowman'],
]

const INFANTRY_UNIT_TYPES = ['Clubman', 'Axeman', 'ShortSwordsman', 'BroadSwordsman', 'LongSwordsman']
const ARCHER_UNIT_TYPES = ['Bowman', 'ImprovedBowman', 'CompositeBowman']

export function getBestUnitFromTechs(technologies: string[], upgrades: string[][], fallback: string): string {
  const found = upgrades.find(([tech]) => technologies.includes(tech))
  return found ? found[1] : fallback
}

export function isAliveUnit(unit: Pick<AIEntityLike, 'hitPoints'>): boolean {
  return (unit.hitPoints ?? 0) > 0
}

function isInfantryUnit(unit: AIEntityLike): boolean {
  return isAliveUnit(unit) && INFANTRY_UNIT_TYPES.includes(unit.type)
}

function isArcherUnit(unit: AIEntityLike): boolean {
  return isAliveUnit(unit) && ARCHER_UNIT_TYPES.includes(unit.type)
}

function isCavalryUnit(unit: AIEntityLike): boolean {
  return isAliveUnit(unit) && unit.type === UNIT_TYPES.scout
}

function isHopliteUnit(unit: AIEntityLike): boolean {
  return isAliveUnit(unit) && unit.type === 'Hoplite'
}

export function classifyMilitaryUnits<TUnit extends AIEntityLike>(units: TUnit[]) {
  const groups = { infantry: [] as TUnit[], archers: [] as TUnit[], cavalry: [] as TUnit[], hoplites: [] as TUnit[] }
  for (const unit of units) {
    if (isInfantryUnit(unit)) groups.infantry.push(unit)
    if (isArcherUnit(unit)) groups.archers.push(unit)
    if (isCavalryUnit(unit)) groups.cavalry.push(unit)
    if (isHopliteUnit(unit)) groups.hoplites.push(unit)
  }
  return groups
}
