import { FAMILY_TYPES, UNIT_TYPES } from '../../constants'
import { findInstancesInSight, getCellsAroundPoint, instancesDistance } from '../../lib'
import type { SchedulerTaskId } from '../../types/context'
import type { UnitEntity } from '../../types/entities'
import type { Animal } from './index'

const BEHAVIOR_CHECK_INTERVAL = 250
const AMBIENT_WALK_DELAY_MIN = 4000
const AMBIENT_WALK_DELAY_MAX = 9000
const AMBIENT_WALK_RANGE = 2

export class AnimalBehavior {
  animal: Animal
  taskId: SchedulerTaskId | null
  private walkTaskId: SchedulerTaskId | null = null
  private started = false
  private updating = false
  private proximityDirty = true
  private nearbyVillager: UnitEntity | null = null
  private _waitingForSpace = false

  get waitingForSpace(): boolean {
    return this._waitingForSpace
  }

  set waitingForSpace(value: boolean) {
    if (this._waitingForSpace === value) return
    this._waitingForSpace = value
    if (this.started) this.animal.context.map.animalProximity?.watch(this)
  }

  get proximityPending(): boolean {
    return this.proximityDirty
  }

  get nextAmbientWalkAt(): number {
    return this.animal.ambientWalkAt ?? 0
  }

  set nextAmbientWalkAt(value: number) {
    this.animal.ambientWalkAt = value
  }

  constructor(animal: Animal) {
    this.animal = animal
    this.taskId = null
  }

  start(): void {
    const animal = this.animal
    if (
      !animal.ambientMovement ||
      animal.isDead ||
      animal.isDestroyed ||
      animal.context.editor ||
      animal.destroyed ||
      this.started
    ) {
      return
    }
    this.started = true
    animal.ambientCheckOriginMs ??= animal.context.scheduler.elapsedMs
    animal.context.map.animalProximity?.watch(this)
    if (animal.ambientWalkAt == null) this.scheduleAmbientWalk()
    else this.armWalkTimer()
    this.invalidateProximity()
  }

  stop(): void {
    this.started = false
    const { scheduler, map } = this.animal.context
    if (this.taskId != null) scheduler.remove(this.taskId)
    if (this.walkTaskId != null) scheduler.remove(this.walkTaskId)
    this.taskId = null
    this.walkTaskId = null
    this.nearbyVillager = null
    this.waitingForSpace = false
    map.animalProximity?.unwatch(this)
  }

  /** Preserve the original per-animal 250 ms reaction phase, without polling. */
  private nextCheckAt(): number {
    const now = this.animal.context.scheduler.elapsedMs
    const origin = this.animal.ambientCheckOriginMs ?? now
    return origin + (Math.floor((now - origin) / BEHAVIOR_CHECK_INTERVAL) + 1) * BEHAVIOR_CHECK_INTERVAL
  }

  private requestCheck(): void {
    if (!this.started || this.taskId != null) return
    const scheduler = this.animal.context.scheduler
    this.taskId = scheduler.addOneShot(
      () => {
        this.taskId = null
        this.update()
      },
      this.nextCheckAt() - scheduler.elapsedMs,
      'animal.behavior'
    )
  }

  invalidateProximity(): void {
    this.proximityDirty = true
    this.requestCheck()
  }

  onStateChanged(): void {
    // Failed pathfinding may call stop() synchronously. Retry that failure only
    // after a proximity/occupancy change, rather than recreating a polling loop.
    if (!this.updating) this.invalidateProximity()
  }

  onSpaceAvailable(): void {
    if (this.waitingForSpace) this.requestCheck()
  }

  private armWalkTimer(): void {
    if (!this.started) return
    const { scheduler } = this.animal.context
    if (this.walkTaskId != null) scheduler.remove(this.walkTaskId)
    const origin = this.animal.ambientCheckOriginMs ?? scheduler.elapsedMs
    const due =
      origin + Math.ceil((this.nextAmbientWalkAt - origin) / BEHAVIOR_CHECK_INTERVAL) * BEHAVIOR_CHECK_INTERVAL
    this.walkTaskId = scheduler.addOneShot(
      () => {
        this.walkTaskId = null
        this.update()
      },
      Math.max(this.nextCheckAt(), due) - scheduler.elapsedMs,
      'animal.ambientWalk'
    )
  }

  scheduleAmbientWalk(): void {
    const {
      context: { map, scheduler },
    } = this.animal
    this.nextAmbientWalkAt = scheduler.elapsedMs + map.randomRange(AMBIENT_WALK_DELAY_MIN, AMBIENT_WALK_DELAY_MAX)
    this.armWalkTimer()
  }

  findNearbyVillager(): UnitEntity | null {
    const animal = this.animal
    const villagers = findInstancesInSight<Animal, UnitEntity>(
      animal,
      (instance: UnitEntity) =>
        instance.family === FAMILY_TYPES.unit &&
        instance.type === UNIT_TYPES.villager &&
        !instance.isDead &&
        !instance.isDestroyed
    )
    return villagers.reduce(
      (closest: UnitEntity | null, villager: UnitEntity) =>
        !closest || instancesDistance(animal, villager) < instancesDistance(animal, closest) ? villager : closest,
      null
    )
  }

  update(): void {
    const animal = this.animal
    if (!this.started) return
    if (animal.isDead || animal.isDestroyed) {
      this.stop()
      return
    }

    this.updating = true
    try {
      if (this.proximityDirty) {
        this.proximityDirty = false
        this.nearbyVillager = this.findNearbyVillager()
      }
      const villager = this.nearbyVillager
      this.waitingForSpace = false
      if (villager && !animal.isFleeing) {
        animal.runaway(villager)
        this.waitingForSpace = !animal.path.length
        return
      }

      if (
        villager ||
        animal.isFleeing ||
        animal.path.length ||
        animal.dest ||
        animal.context.scheduler.elapsedMs < this.nextAmbientWalkAt
      ) {
        return
      }

      this.walkNearby()
      this.scheduleAmbientWalk()
    } finally {
      this.updating = false
    }
  }

  walkNearby(): void {
    const animal = this.animal
    const {
      context: { map },
    } = animal
    const cells = getCellsAroundPoint(
      animal.i,
      animal.j,
      map.grid,
      animal.ambientWalkRange ?? AMBIENT_WALK_RANGE,
      cell => !cell.solid && (cell.i !== animal.i || cell.j !== animal.j)
    )
    const destination = map.randomItem(cells)
    if (destination) animal.sendTo(destination)
  }
}
