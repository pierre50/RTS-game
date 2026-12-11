import { Assets } from 'pixi.js'
import {
  ACTION_TYPES,
  BUILDING_TYPES,
  MENU_INFO_IDS,
  SHEET_TYPES,
  UNIT_TYPES,
  WORK_FOOD_TYPES,
  WORK_TYPES,
} from '../../constants'
import {
  getActionCondition,
  getClosestInstanceWithPath,
  getInstanceDegree,
  getInstancePath,
  getWorkWithLoadingType,
} from '../../lib'
import { t } from '../../lib/lang'
import type { BuildingEntity, RuntimeEntity, UnitCommandOptions, UnitEntity } from '../../types/entities'
import type { RuntimeCell } from '../../types/map'
import type { ActionProps } from '../../lib/combat'

function isRuntimeEntity(value: RuntimeEntity | RuntimeCell | null | undefined): value is RuntimeEntity {
  return Boolean(value && !('has' in value && 'corpses' in value))
}

function getActionSheet(work: string | null | undefined, action: string | null | undefined, unit: UnitEntity) {
  if (!work) {
    return
  }
  const actionSheet = action === ACTION_TYPES.takemeat ? SHEET_TYPES.harvest : SHEET_TYPES.action
  return Assets.cache.get(unit.allAssets?.[work]?.[actionSheet] ?? '')
}

function checkActionCondition(
  source: UnitEntity,
  target: RuntimeEntity | null | undefined,
  action?: string,
  props?: ActionProps
): boolean {
  if (!target) return false
  return getActionCondition(source, target, action ?? '', props)
}

export class UnitCommands {
  unit: UnitEntity

  constructor(unit: UnitEntity) {
    this.unit = unit
  }

  refreshWorkAssets(action: string | null): void {
    const unit = this.unit
    const workAssets = unit.work ? unit.allAssets?.[unit.work] : null
    if (!workAssets) return
    unit.actionSheet = getActionSheet(unit.work, action, unit)
    unit.standingSheet = Assets.cache.get(workAssets[SHEET_TYPES.standing])
    unit.walkingSheet = Assets.cache.get(unit.loading ? workAssets.loadedSheet : workAssets[SHEET_TYPES.walking])
    unit.dyingSheet = Assets.cache.get(workAssets[SHEET_TYPES.dying])
    unit.corpseSheet = Assets.cache.get(workAssets[SHEET_TYPES.corpse])
  }

  isRedundantOrder(
    target: RuntimeEntity | null | undefined,
    work: string | null | undefined,
    action: string | null | undefined
  ): boolean {
    const unit = this.unit
    const dest = isRuntimeEntity(unit.dest) ? unit.dest : null
    if (!target || dest?.label !== target.label) return false
    if (unit.work !== work || unit.action !== action) return false
    return (unit.path?.length ?? 0) > 0 || Boolean(unit.isUnitAtDest?.(action, target))
  }

  commonSendTo(
    target: RuntimeEntity,
    work: string,
    action: string | null,
    keepPrevious: boolean | UnitCommandOptions,
    immediate = false,
    preserveBuildQueue = false
  ) {
    const unit = this.unit
    const menu = unit.context?.menu
    if (!target || unit.isDead) return false
    const remembered = unit.canUseRememberedTarget?.(target, action)
    if (target.isDestroyed && !remembered) return false
    if (!preserveBuildQueue) unit.buildQueue = []
    if (action && !remembered && !checkActionCondition(unit, target, action)) return false
    if (unit.actionLocked) return unit.queueOrder?.(target, action)
    if (this.isRedundantOrder(target, work, action)) return false

    const shouldRememberPreviousTask =
      keepPrevious &&
      unit.type === UNIT_TYPES.villager &&
      unit.work !== WORK_TYPES.builder &&
      unit.action !== ACTION_TYPES.build &&
      unit.dest &&
      !unit.previousDest &&
      !unit.previousTargetMemory

    if (shouldRememberPreviousTask) {
      unit.rememberPreviousTarget?.()
      unit.previousDest = unit.dest
      unit.previousWork = unit.work
    } else if (!keepPrevious) {
      if (unit.previousTargetMemory) unit.owner?.views?.forgetTarget?.(unit.previousTargetMemory)
      unit.previousTargetMemory = null
      unit.previousWork = null
    }

    const workFromLoading = getWorkWithLoadingType(unit.loadingType ?? '')
    if (
      work !== WORK_TYPES.builder &&
      work !== workFromLoading &&
      !(WORK_FOOD_TYPES.includes(work) && WORK_FOOD_TYPES.includes(workFromLoading ?? ''))
    ) {
      unit.loading = 0
      unit.loadingType = null
      unit.updateInterfaceLoading?.()
    }
    if (unit.work !== work || unit.action !== action) {
      unit.work = work
      if (unit.owner?.isPlayed && unit.owner.selectedUnit === unit) {
        menu?.updateInfo?.(
          MENU_INFO_IDS.type,
          t(unit.type === UNIT_TYPES.villager ? unit.work || unit.type : unit.type)
        )
      }
      this.refreshWorkAssets(action)
      // If the unit is already moving when AI/job assignment changes its role,
      // refresh the walking animation immediately so the sprite matches the new work.
      if (unit.path?.length) {
        unit.setTextures?.(SHEET_TYPES.walking)
      }
    }
    unit.previousDest = keepPrevious ? unit.previousDest : null

    // AI job switches must bypass the public command throttle, otherwise the villager
    // can change work/action while still keeping the old destination.
    if (immediate || !unit.owner?.isPlayed) {
      return unit.sendToEvt?.(target, action ?? undefined)
    }
    return unit.sendTo?.(target, action ?? undefined)
  }

  sendToWithCell(target: RuntimeEntity, arrivalCell: RuntimeCell, action: string) {
    const unit = this.unit
    const map = unit.context?.map
    if (unit.actionLocked) {
      return unit.queueOrder?.(() => this.sendToWithCell(target, arrivalCell, action))
    }
    map?.blockedMovement?.cancel(unit)
    unit.handleChangeDest?.()
    unit.stopInterval?.()
    if (!target || target.isDestroyed || unit.isDead || !arrivalCell) return false
    if (action && !checkActionCondition(unit, target, action)) return false
    if (unit.isUnitAtDest?.(action, target)) {
      unit.setDest?.(target)
      unit.action = action
      unit.degree = getInstanceDegree(unit, target.x, target.y)
      unit.getAction?.(action)
      return true
    }
    if (!map) return false
    const path = getInstancePath(unit, arrivalCell.i, arrivalCell.j, map)
    if (path.length) {
      unit.setDest?.(target)
      unit.action = action
      unit.setPath?.(path)
      return true
    } else {
      unit.sendToEvt?.(target, action)
      return true
    }
  }

  sendToDelivery() {
    const unit = this.unit
    const map = unit.context?.map
    let buildingTypes: string[] = []
    if (unit.category === 'Boat') {
      buildingTypes = [BUILDING_TYPES.dock]
    } else {
      buildingTypes = [BUILDING_TYPES.townCenter]
      const buildings = {
        Granary: unit.owner?.config.buildings.Granary,
        StoragePit: unit.owner?.config.buildings.StoragePit,
      }
      for (const [key, value] of Object.entries(buildings)) {
        const accept = (value as { accept?: string[] } | undefined)?.accept
        if (accept && accept.includes(unit.loadingType ?? '')) {
          buildingTypes.push(key)
          break
        }
      }
    }

    const targets = (unit.owner?.buildings ?? []).filter(building =>
      checkActionCondition(unit, building, ACTION_TYPES.delivery, { buildingTypes })
    )
    const target = getClosestInstanceWithPath<RuntimeEntity, RuntimeCell>(unit, targets, targets.length, candidate =>
      Boolean(unit.isUnitAtDest?.(ACTION_TYPES.delivery, candidate))
    )
    if (!target) {
      unit.stop?.()
      return
    }
    // Rerouting a delivery must retain the resource to return to, not the lost depot.
    if (unit.action !== ACTION_TYPES.delivery) {
      unit.rememberPreviousTarget?.()
      if (unit.dest) {
        unit.previousDest = unit.dest
      } else if (map) {
        unit.previousDest = map.grid[unit.i][unit.j]
      }
    }
    unit.sendToEvt?.(target.instance, ACTION_TYPES.delivery)
  }

  sendToFish(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.fisher, ACTION_TYPES.fishing, false, immediate)
  }

  sendToAttack(target: RuntimeEntity) {
    if (
      !this.unit.canUseRememberedTarget?.(target, ACTION_TYPES.attack) &&
      !checkActionCondition(this.unit, target, ACTION_TYPES.attack)
    )
      return
    return this.commonSendTo(target, WORK_TYPES.attacker, ACTION_TYPES.attack, { resource: 'attack' })
  }

  sendToConvert(target: RuntimeEntity) {
    return this.commonSendTo(target, WORK_TYPES.healer, ACTION_TYPES.convert, false)
  }

  sendToTakeMeat(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(
      target,
      WORK_TYPES.hunter,
      ACTION_TYPES.takemeat,
      { actionSheet: SHEET_TYPES.harvest },
      immediate
    )
  }

  sendToHunt(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.hunter, ACTION_TYPES.hunt, false, immediate)
  }

  sendToBuilding(target: BuildingEntity, preserveBuildQueue = false, immediate = false) {
    if (!preserveBuildQueue) this.unit.buildQueue = []
    return this.commonSendTo(target, WORK_TYPES.builder, ACTION_TYPES.build, true, immediate, true)
  }

  sendToBuildingQueue(targets: BuildingEntity[]) {
    this.unit.buildQueue = targets.filter(target => checkActionCondition(this.unit, target, ACTION_TYPES.build))
    return this.continueBuildingQueue()
  }

  continueBuildingQueue(): boolean {
    const unit = this.unit
    while (unit.buildQueue?.length) {
      const target = unit.buildQueue[0]
      if (checkActionCondition(unit, target, ACTION_TYPES.build)) {
        unit.previousDest = null
        this.sendToBuilding(target, true, true)
        return true
      }
      unit.buildQueue.shift()
    }
    unit.buildQueue = []
    return false
  }

  sendToFarm(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.farmer, ACTION_TYPES.farm, false, immediate)
  }

  sendToTree(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.woodcutter, ACTION_TYPES.chopwood, false, immediate)
  }

  sendToBerrybush(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.forager, ACTION_TYPES.forageberry, false, immediate)
  }

  sendToStone(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.stoneminer, ACTION_TYPES.minestone, false, immediate)
  }

  sendToGold(target: RuntimeEntity, immediate = false) {
    return this.commonSendTo(target, WORK_TYPES.goldminer, ACTION_TYPES.minegold, false, immediate)
  }
}
