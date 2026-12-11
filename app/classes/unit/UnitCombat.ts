import { Assets } from 'pixi.js'
import { ACTION_TYPES, FAMILY_TYPES, MENU_INFO_IDS, SHEET_TYPES, UNIT_TYPES, WORK_TYPES } from '../../constants'
import {
  degreeToDirection,
  findInstancesInSight,
  getClosestInstanceWithPath,
  getHitPointsWithDamage,
  getInstanceDegree,
  instanceContactInstance,
  playAudibleSoundCue,
  shouldFleeWhenAttacked,
} from '../../lib'
import { AttackCooldown } from '../../lib/AttackCooldown'
import { Projectile } from '../Projectile'
import type { RuntimeEntity, UnitEntity } from '../../types/entities'
import type { RuntimeCell } from '../../types/map'

function isRuntimeEntity(value: RuntimeEntity | RuntimeCell | null | undefined): value is RuntimeEntity {
  return Boolean(value && !('has' in value && 'corpses' in value))
}

export class UnitCombat {
  unit: UnitEntity
  cooldown = new AttackCooldown()

  constructor(unit: UnitEntity) {
    this.unit = unit
  }

  startAttackInterval(callback: () => void, immediateFirst: boolean, name: string) {
    const unit = this.unit
    const interval = (unit.rateOfFire ?? 1) * 1000
    const now = unit.context?.scheduler?.elapsedMs ?? 0
    const delay = this.cooldown.remaining(now, interval, immediateFirst)
    unit.startInterval?.(callback, interval, delay === 0, name, delay)
  }

  consumeAttackCooldown(): void {
    this.cooldown.consume(this.unit.context?.scheduler?.elapsedMs ?? 0, (this.unit.rateOfFire ?? 1) * 1000)
  }

  setStandingPose() {
    const unit = this.unit
    const sprite = unit.sprite
    if (!sprite) return
    sprite.loop = true
    sprite.onComplete = undefined
    unit.setTextures?.(SHEET_TYPES.standing)
  }

  playSingleAttackAnimation(onFire: () => void) {
    const unit = this.unit
    const sprite = unit.sprite
    if (!sprite) return

    unit.actionLocked = true
    sprite.loop = false
    sprite.onComplete = () => {
      sprite.onComplete = undefined
      unit.actionLocked = false
      sprite.loop = true
      const hadPendingOrder = unit.flushPendingOrder?.()
      if (hadPendingOrder) return
      if (!unit.isDead && unit.action === ACTION_TYPES.attack) {
        this.setStandingPose()
      } else {
        sprite.loop = true
      }
    }
    unit.setTextures?.(SHEET_TYPES.action)
    onFire()
  }

  performRangedAttackCycle(launchProjectile: () => void) {
    const unit = this.unit
    if (unit.actionLocked) return
    if (unit.updateTargetOrder?.()) return

    if (!unit.getActionCondition?.(unit.dest)) {
      const dest = isRuntimeEntity(unit.dest) ? unit.dest : null
      if (dest && (dest.hitPoints ?? 0) <= 0) {
        dest.die?.()
      }
      unit.affectNewDest?.()
      return
    }
    this.syncMovingTargetDirection()
    if (!unit.isUnitAtDest?.(unit.action, unit.dest)) {
      unit.sendToEvt?.(unit.dest ?? null, ACTION_TYPES.attack, { forceRepath: true })
      return
    }
    this.consumeAttackCooldown()
    this.playSingleAttackAnimation(() => launchProjectile())
  }

  isAttacked(instance: RuntimeEntity | null) {
    const unit = this.unit
    if (unit.context?.editor) {
      return
    }
    if (!instance || unit.isDead) {
      return
    }
    unit.owner?.reportThreat?.(unit, instance)
    if (shouldFleeWhenAttacked(unit)) {
      unit.runaway?.(instance)
      return
    }
    if (!unit.getActionCondition?.(instance, ACTION_TYPES.attack)) {
      return
    }
    if (unit.dest === instance) {
      return
    }
    if (
      (unit.action === ACTION_TYPES.attack || unit.action === ACTION_TYPES.hunt) &&
      unit.getActionCondition?.(unit.dest) &&
      unit.isUnitAtDest?.(unit.action, unit.dest)
    ) {
      return
    }
    if (unit.handleIsAttacked?.(instance, unit)) return
    const currentDest = unit.dest
    unit.rememberPreviousTarget?.()
    const rememberedTask = unit.previousTargetMemory
    const previousWork = unit.work
    if (unit.type === UNIT_TYPES.villager) {
      if (instance.family === FAMILY_TYPES.animal) {
        unit.sendToHunt?.(instance)
      } else {
        unit.sendToAttack?.(instance)
      }
    } else {
      unit.sendTo(instance, ACTION_TYPES.attack)
    }
    unit.previousDest = currentDest
    if (rememberedTask) {
      unit.previousTargetMemory = rememberedTask
      unit.owner?.views.trackTarget?.(rememberedTask)
      unit.previousWork = previousWork
    }
  }

  detect(instance: RuntimeEntity | null) {
    const unit = this.unit
    if (unit.context?.editor) return
    if (
      unit.work === WORK_TYPES.attacker &&
      instance &&
      instance.family === FAMILY_TYPES.unit &&
      !unit.path?.length &&
      !unit.dest &&
      unit.getActionCondition?.(instance, ACTION_TYPES.attack)
    ) {
      unit.sendTo?.(instance, ACTION_TYPES.attack)
    }
  }

  handleAffectNewDestHunter(): boolean {
    const unit = this.unit
    const unitAsInstance = unit
    const firstTargets = findInstancesInSight<UnitEntity, RuntimeEntity>(unitAsInstance, instance =>
      Boolean(unit.getActionCondition?.(instance, ACTION_TYPES.takemeat))
    )
    if (firstTargets.length) {
      const target = getClosestInstanceWithPath<RuntimeEntity, RuntimeCell>(
        unitAsInstance,
        firstTargets,
        6,
        candidate => Boolean(unit.isUnitAtDest?.(ACTION_TYPES.takemeat, candidate))
      )
      if (target) {
        if (unit.action !== ACTION_TYPES.takemeat) {
          unit.action = ACTION_TYPES.takemeat
          const workAssets = unit.work ? unit.allAssets?.[unit.work] : undefined
          if (workAssets) {
            unit.actionSheet = Assets.cache.get(workAssets.harvestSheet)
          }
        }
        unit.setDest?.(target.instance)
        if (instanceContactInstance(unitAsInstance, target.instance)) {
          unit.degree = getInstanceDegree(unitAsInstance, target.instance.x, target.instance.y)
          unit.getAction?.(unit.action)
          return true
        }
        unit.setPath?.(target.path)
        return true
      }
    }
    const secondTargets = findInstancesInSight<UnitEntity, RuntimeEntity>(unitAsInstance, instance =>
      Boolean(unit.getActionCondition?.(instance, ACTION_TYPES.hunt))
    )
    if (secondTargets.length) {
      const target = getClosestInstanceWithPath<RuntimeEntity, RuntimeCell>(
        unitAsInstance,
        secondTargets,
        6,
        candidate => Boolean(unit.isUnitAtDest?.(ACTION_TYPES.hunt, candidate))
      )
      if (target) {
        if (unit.action !== ACTION_TYPES.hunt) {
          unit.action = ACTION_TYPES.hunt
          const workAssets = unit.work ? unit.allAssets?.[unit.work] : undefined
          if (workAssets) {
            unit.actionSheet = Assets.cache.get(workAssets.actionSheet)
          }
        }
        unit.setDest?.(target.instance)
        if (unit.isUnitAtDest?.(ACTION_TYPES.hunt, target.instance)) {
          unit.degree = getInstanceDegree(unitAsInstance, target.instance.x, target.instance.y)
          unit.getAction?.(unit.action)
          return true
        }
        unit.setPath?.(target.path)
        return true
      }
    }
    return false
  }

  syncMovingTargetDirection() {
    const unit = this.unit
    const dest = isRuntimeEntity(unit.dest) ? unit.dest : null
    if (unit.destHasMoved?.() && dest && unit.realDest) {
      unit.realDest.i = dest.i
      unit.realDest.j = dest.j
      unit.realDest.x = dest.x
      unit.realDest.y = dest.y
      const oldDeg = unit.degree
      unit.degree = getInstanceDegree(unit, dest.x, dest.y)
      if (degreeToDirection(oldDeg ?? 0) !== degreeToDirection(unit.degree ?? 0)) {
        unit.setTextures?.(SHEET_TYPES.action)
      }
    }
  }

  handleAttackAction() {
    const unit = this.unit
    const map = unit.context?.map
    const menu = unit.context?.menu
    const player = unit.owner

    if (!unit.getActionCondition?.(unit.dest)) {
      unit.affectNewDest?.()
      return
    }
    if (unit.range && unit.type !== UNIT_TYPES.villager) {
      this.setStandingPose()
      const launchProjectile = () => {
        const dest = isRuntimeEntity(unit.dest) ? unit.dest : null
        if (!dest || !unit.getActionCondition?.(dest) || !unit.realDest || !map) return
        playAudibleSoundCue(unit, unit.sounds?.attack)
        const projectile = new Projectile(
          {
            owner: unit,
            target: dest,
            type: unit.projectile || '',
            destination: unit.realDest,
          },
          unit.context!
        )
        map.addChild(projectile)
      }
      this.startAttackInterval(() => this.performRangedAttackCycle(launchProjectile), true, 'unit.rangedAttack')
    } else {
      const sprite = unit.sprite
      if (!sprite) return
      sprite.loop = true
      sprite.onComplete = undefined
      unit.setTextures?.(SHEET_TYPES.action)
      this.startAttackInterval(
        () => {
          if (unit.updateTargetOrder?.()) return
          const dest = isRuntimeEntity(unit.dest) ? unit.dest : null
          if (!unit.getActionCondition?.(dest)) {
            if (dest && (dest.hitPoints ?? 0) <= 0) {
              dest.die?.()
            }
            unit.affectNewDest?.()
            return
          }
          this.syncMovingTargetDirection()
          if (!unit.isUnitAtDest?.(unit.action, dest)) {
            unit.sendToEvt?.(dest ?? null, ACTION_TYPES.attack, { forceRepath: true })
            return
          }
          this.consumeAttackCooldown()
          if (unit.sounds && unit.sounds.hit) {
            playAudibleSoundCue(unit, unit.sounds.hit)
          }
          if (dest && (dest.hitPoints ?? 0) > 0) {
            dest.hitPoints = getHitPointsWithDamage(unit, dest)
            if (dest.selected) {
              dest.drawHealthBar?.()
              if (
                player?.selectedUnit === dest ||
                player?.selectedBuilding === dest ||
                player?.selectedOther === dest
              ) {
                menu?.updateInfo?.(MENU_INFO_IDS.hitPoints, dest.hitPoints + '/' + dest.totalHitPoints)
              }
            }
            dest.isAttacked?.(unit)
            if ((dest.hitPoints ?? 0) <= 0) {
              dest.die?.()
              unit.affectNewDest?.()
            }
          }
        },
        false,
        'unit.meleeAttack'
      )
    }
  }
}
