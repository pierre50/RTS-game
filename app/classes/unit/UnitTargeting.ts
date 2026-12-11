import { ACTION_TYPES, FAMILY_TYPES } from '../../constants'
import { playerCanSeeInstance } from '../../lib'
import type { RuntimeEntity, UnitEntity } from '../../types/entities'
import type { RuntimeCell } from '../../types/map'
import type { TargetMemory } from '../../types/targetMemory'

const REMEMBERED_ACTIONS = new Set<string>([
  ACTION_TYPES.hunt,
  ACTION_TYPES.attack,
  ACTION_TYPES.convert,
  ACTION_TYPES.chopwood,
  ACTION_TYPES.forageberry,
  ACTION_TYPES.minegold,
  ACTION_TYPES.minestone,
  ACTION_TYPES.takemeat,
  ACTION_TYPES.fishing,
])

function isEntity(target: unknown): target is RuntimeEntity {
  return Boolean(target && typeof target === 'object' && 'family' in target && target.family !== FAMILY_TYPES.cell)
}

/** Keeps the logical order separate from the cell used to search for its target. */
export class UnitTargeting {
  constructor(private unit: UnitEntity) {}

  private canObserve(target: RuntimeEntity): boolean {
    return Boolean(this.unit.context?.map?.revealEverything || playerCanSeeInstance(target, this.unit.owner))
  }

  private isStatic(memory: Pick<TargetMemory, 'family' | 'isDead'>): boolean {
    return (
      memory.family === FAMILY_TYPES.resource ||
      memory.family === FAMILY_TYPES.building ||
      (memory.family === FAMILY_TYPES.animal && Boolean(memory.isDead))
    )
  }

  canUseRememberedTarget(target: RuntimeEntity, action: string | null): boolean {
    if (!action || !REMEMBERED_ACTIONS.has(action) || !this.unit.owner?.views || this.canObserve(target)) return false
    const memory = this.unit.targetMemory
    return Boolean(
      (memory?.label === target.label && memory.action === action) ||
        ([FAMILY_TYPES.resource, FAMILY_TYPES.building].includes(target.family) &&
          this.unit.owner.views.isViewed(target.i, target.j))
    )
  }

  clearTargetMemory(includePrevious = false): void {
    const unit = this.unit
    if (unit.targetMemory) unit.owner?.views?.forgetTarget?.(unit.targetMemory)
    unit.targetMemory = null
    unit.searchingTarget = false
    if (includePrevious) {
      if (unit.previousTargetMemory) unit.owner?.views?.forgetTarget?.(unit.previousTargetMemory)
      unit.previousTargetMemory = null
    }
  }

  rememberTarget(target: RuntimeEntity | RuntimeCell | null, action: string | null): void {
    const unit = this.unit
    if (unit.searchingTarget && !isEntity(target) && action === unit.targetMemory?.action) return
    if (!action || !REMEMBERED_ACTIONS.has(action) || !isEntity(target) || !unit.owner?.views) {
      this.clearTargetMemory()
      return
    }
    if (unit.targetMemory?.label === target.label && unit.targetMemory.action === action) return
    this.clearTargetMemory()
    if (!this.canObserve(target) && !this.canUseRememberedTarget(target, action)) return
    // Hidden static targets may be ordered from explored terrain. Only their
    // identity and fixed position are known; never copy their hidden live state.
    unit.targetMemory = {
      label: target.label,
      family: target.family,
      type: target.type,
      action,
      i: target.i,
      j: target.j,
      x: target.x,
      y: target.y,
      size: target.size || 1,
    }
    unit.owner.views.trackTarget?.(unit.targetMemory)
    unit.owner.views.observeTarget?.(target, unit.context?.map?.revealEverything)
  }

  rememberPreviousTarget(): void {
    const unit = this.unit
    if (!unit.targetMemory) this.rememberTarget(unit.dest ?? null, unit.action ?? null)
    if (unit.previousTargetMemory) unit.owner?.views?.forgetTarget?.(unit.previousTargetMemory)
    unit.previousTargetMemory = unit.targetMemory ? { ...unit.targetMemory } : null
    if (unit.previousTargetMemory) unit.owner?.views?.trackTarget?.(unit.previousTargetMemory)
  }

  resumePreviousTarget(): void {
    const unit = this.unit
    const memory = unit.previousTargetMemory
    if (!memory) return
    this.clearTargetMemory()
    unit.previousTargetMemory = null
    unit.previousDest = null
    unit.targetMemory = memory
    unit.refreshWorkAssets?.(memory.action)
    this.resumeTargetOrder()
  }

  resumeTargetOrder(): void {
    const unit = this.unit
    const memory = unit.targetMemory
    if (!memory) return
    unit.owner?.views?.trackTarget?.(memory)
    if (unit.previousTargetMemory) unit.owner?.views?.trackTarget?.(unit.previousTargetMemory)
    unit.action = memory.action
    unit.path = []
    unit.searchingTarget = false
    unit.dest = unit.context?.map.grid[memory.i]?.[memory.j] ?? null
    // updateTargetOrder either reacquires the entity, travels to the memory,
    // or resolves an observed disappearance. It never needs a surviving object.
    this.updateTargetOrder()
  }

  private findTarget(memory: TargetMemory): RuntimeEntity | null {
    const unit = this.unit
    const map = unit.context?.map
    if (isEntity(unit.dest) && unit.dest.label === memory.label) return unit.dest
    const found = map?.getIndexedChildByLabel?.(memory.label)
    return isEntity(found) ? found : null
  }

  private finishSearch(): boolean {
    const unit = this.unit
    this.clearTargetMemory()
    unit.dest = null
    unit.realDest = null
    unit.path = []
    unit.affectNewDest?.()
    return true
  }

  /** Returns true when it has replaced the current action/movement. */
  updateTargetOrder(): boolean {
    const unit = this.unit
    if (unit.isDead) return false
    if (
      isEntity(unit.dest) &&
      (!unit.targetMemory || unit.targetMemory.action !== unit.action || unit.targetMemory.label !== unit.dest.label)
    )
      this.rememberTarget(unit.dest, unit.action ?? null)
    if (
      !unit.targetMemory &&
      unit.owner?.views &&
      isEntity(unit.dest) &&
      REMEMBERED_ACTIONS.has(unit.action ?? '') &&
      !this.canObserve(unit.dest)
    ) {
      unit.stop?.()
      return true
    }
    const memory = unit.targetMemory
    const map = unit.context?.map
    if (!memory || !map || memory.action !== unit.action) return false
    const target = this.findTarget(memory)
    if (target && this.canObserve(target)) {
      // Pixi releases the position on destroy; a retained destination can no
      // longer be observed even though its identity and grid cell still exist.
      if (target.isDestroyed) return this.finishSearch()
      unit.owner?.views?.observeTarget?.(target, map.revealEverything)
      if (unit.searchingTarget || !isEntity(unit.dest)) {
        unit.searchingTarget = false
        unit.sendToEvt?.(target, memory.action, { forceRepath: true })
        return true
      }
      return false
    }
    const exhausted = memory.quantity != null && memory.quantity <= 0
    const deadTarget =
      memory.isDead &&
      !(memory.family === FAMILY_TYPES.animal && [ACTION_TYPES.hunt, ACTION_TYPES.takemeat].includes(memory.action))
    if (memory.isDestroyed || exhausted || deadTarget) return this.finishSearch()

    // For a fixed target, seeing the old footprint is enough to confirm absence.
    // For a moving target, that empty cell doesn't reveal where it went: finish
    // the search at the last observation rather than stopping at firing range.
    const radius = memory.size === 3 ? 1 : 0
    if (this.isStatic(memory)) {
      for (let i = memory.i - radius; i <= memory.i + radius; i++) {
        for (let j = memory.j - radius; j <= memory.j + radius; j++) {
          if (unit.owner?.views.isVisible(i, j) || map.revealEverything) return this.finishSearch()
        }
      }
    }
    const sameDestination = unit.dest?.i === memory.i && unit.dest?.j === memory.j
    if (unit.searchingTarget && sameDestination && unit.path?.length) return false
    if ((unit.searchingTarget && sameDestination) || (unit.i === memory.i && unit.j === memory.j))
      return this.finishSearch()
    // Let an already launched attack finish; don't turn its animation lock into
    // a queued search that could overwrite a more recent player order.
    if (unit.actionLocked) return true
    const cell = map.grid[memory.i]?.[memory.j]
    if (!cell) return this.finishSearch()
    unit.searchingTarget = true
    unit.sendToEvt?.(cell, memory.action, { forceRepath: true })
    return true
  }
}
