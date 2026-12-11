import { BUCKET_SIZE, FAMILY_TYPES, UNIT_TYPES } from '../constants'
import { PATH_SEARCH_MARGIN } from './Pathfinding'

type Position = { i: number; j: number }
type Entity = Position & { family: string; type: string }

export interface AnimalProximityObserver {
  animal: Position & { sight: number }
  waitingForSpace: boolean
  readonly proximityPending: boolean
  invalidateProximity(): void
  onSpaceAvailable(): void
  stop(): void
}

type Subscription = { keys: string[]; bounds: string }

/** Local subscriptions use the same partition size as the map's entity buckets.
 * No global animal scan is needed when a villager moves or a cell is freed.
 */
export class AnimalProximity {
  private buckets = new Map<string, Set<AnimalProximityObserver>>()
  private subscriptions = new Map<AnimalProximityObserver, Subscription>()
  private animals = new Map<Position, AnimalProximityObserver>()
  private destroyed = false

  watch(observer: AnimalProximityObserver): void {
    if (this.destroyed) return
    this.animals.set(observer.animal, observer)
    this.reindex(observer)
  }

  unwatch(observer: AnimalProximityObserver): void {
    for (const key of this.subscriptions.get(observer)?.keys ?? []) {
      const bucket = this.buckets.get(key)
      bucket?.delete(observer)
      if (!bucket?.size) this.buckets.delete(key)
    }
    this.subscriptions.delete(observer)
    this.animals.delete(observer.animal)
  }

  private reindex(observer: AnimalProximityObserver): void {
    const { i, j, sight } = observer.animal
    // A blocked escape may need a detour outside sight. Subscribe to the whole
    // path search envelope until movement succeeds, without broadening detection.
    const radius = sight + (observer.waitingForSpace ? PATH_SEARCH_MARGIN : 0)
    const minI = Math.floor((i - radius) / BUCKET_SIZE),
      maxI = Math.floor((i + radius) / BUCKET_SIZE)
    const minJ = Math.floor((j - radius) / BUCKET_SIZE),
      maxJ = Math.floor((j + radius) / BUCKET_SIZE)
    const bounds = `${minI},${maxI},${minJ},${maxJ}`
    if (this.subscriptions.get(observer)?.bounds === bounds) return
    this.unwatch(observer)
    this.animals.set(observer.animal, observer)
    const keys: string[] = []
    for (let bi = minI; bi <= maxI; bi++) {
      for (let bj = minJ; bj <= maxJ; bj++) {
        const key = `${bi},${bj}`
        let bucket = this.buckets.get(key)
        if (!bucket) this.buckets.set(key, (bucket = new Set()))
        bucket.add(observer)
        keys.push(key)
      }
    }
    this.subscriptions.set(observer, { keys, bounds })
  }

  /** Call after the entity index has changed, including removal and boarding. */
  changed(instance: Entity, oldI = instance.i, oldJ = instance.j): void {
    if (!this.subscriptions.size) return
    const ownObserver = this.animals.get(instance)
    if (ownObserver) {
      this.reindex(ownObserver)
      ownObserver.invalidateProximity()
    }
    if (instance.family !== FAMILY_TYPES.unit || instance.type !== UNIT_TYPES.villager) return

    this.notifyAt(oldI, oldJ)
    if (oldI !== instance.i || oldJ !== instance.j) this.notifyAt(instance.i, instance.j)
  }

  private notifyAt(i: number, j: number): void {
    const bucket = this.buckets.get(`${Math.floor(i / BUCKET_SIZE)},${Math.floor(j / BUCKET_SIZE)}`)
    if (!bucket) return
    for (const observer of bucket) {
      // The pending search will read the latest complete neighborhood. Avoid
      // dispatching the same notification for every villager in a moving group.
      if (observer.proximityPending) continue
      const animal = observer.animal
      if ((animal.i - i) ** 2 + (animal.j - j) ** 2 <= animal.sight ** 2) observer.invalidateProximity()
    }
  }

  spaceAvailable(i: number, j: number): void {
    if (!this.subscriptions.size) return
    const bucket = this.buckets.get(`${Math.floor(i / BUCKET_SIZE)},${Math.floor(j / BUCKET_SIZE)}`)
    for (const observer of bucket ?? []) {
      const animal = observer.animal
      const radius = animal.sight + PATH_SEARCH_MARGIN
      if (observer.waitingForSpace && Math.abs(animal.i - i) <= radius && Math.abs(animal.j - j) <= radius) {
        observer.onSpaceAvailable()
      }
    }
  }

  destroy(): void {
    this.destroyed = true
    for (const observer of this.subscriptions.keys()) observer.stop()
    this.subscriptions.clear()
    this.animals.clear()
    this.buckets.clear()
  }
}
