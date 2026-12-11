import { ACTION_TYPES, FAMILY_TYPES } from '../../constants'
import { getActionCondition, instancesDistance } from '../../lib'
import { Projectile } from '../Projectile'
import type { RuntimeEntity } from '../../types/entities'
import type { Building } from './index'
import { AttackCooldown } from '../../lib/AttackCooldown'

export class BuildingCombat {
  building: Building
  target: RuntimeEntity | null = null
  cooldown = new AttackCooldown()

  constructor(building: Building) {
    this.building = building
  }

  isTargetInRange(target: RuntimeEntity | null): boolean {
    const building = this.building
    return Boolean(
      target &&
      building.isBuilt &&
      !building.isDead &&
      building.range &&
      getActionCondition(building, target, ACTION_TYPES.attack) &&
      instancesDistance(building, target) <= building.range
    )
  }

  attackAction(target: RuntimeEntity): void {
    const building = this.building
    if (!building.isBuilt || building.isDead || !building.range || !building.projectile) return
    const projectileType = building.projectile
    this.target = target
    const interval = building.rateOfFire * 1000
    const delay = this.cooldown.remaining(building.context.scheduler.elapsedMs, interval, true)
    const {
      context: { map },
    } = building
    building.startAttackInterval(
      () => {
        if (this.isTargetInRange(target)) {
          this.cooldown.consume(building.context.scheduler.elapsedMs, interval)
          const projectile = new Projectile({ owner: building, type: projectileType, target }, building.context)
          map.addChild(projectile)
        } else {
          building.stopAttackInterval()
          this.target = null
        }
      },
      building.rateOfFire,
      delay
    )
  }

  detect(instance: RuntimeEntity): void {
    const building = this.building
    if (building.context.editor) return
    if (
      building.isBuilt &&
      building.range &&
      !(building.attackIntervalId != null && this.isTargetInRange(this.target)) &&
      instance.family !== FAMILY_TYPES.animal &&
      getActionCondition(building, instance, ACTION_TYPES.attack) &&
      instancesDistance(building, instance) <= building.range
    ) {
      this.attackAction(instance)
    }
  }

  isAttacked(instance: RuntimeEntity): void {
    const building = this.building
    if (building.context.editor) return
    if (building.isDead || !getActionCondition(building, instance, ACTION_TYPES.attack)) return
    building.owner.reportThreat?.(building, instance)
    if (
      building.isBuilt &&
      building.range &&
      !(building.attackIntervalId != null && this.isTargetInRange(this.target)) &&
      getActionCondition(building, instance, ACTION_TYPES.attack) &&
      instancesDistance(building, instance) <= building.range
    ) {
      this.attackAction(instance)
    }
    building.updateHitPoints(ACTION_TYPES.attack)
  }
}
