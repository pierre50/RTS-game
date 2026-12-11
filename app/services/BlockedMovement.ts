import type { SchedulerLike } from '../types/context'
import type { UnitEntity } from '../types/entities'

const BUCKET_SIZE = 8
const WAKE_RADIUS = 2
const PUMP_INTERVAL = 50
const MIN_RETRY_DELAY = 250
const FALLBACK_DELAY = 1000
const MAX_FALLBACK_DELAY = 8000
const MAX_RETRIES_PER_PUMP = 4
const PUMP_BUDGET_MS = 2

type WaitingMove = {
  dest: UnitEntity['dest']
  retry: () => void
  keys: Set<string>
  nextAllowedAt: number
  fallbackAt: number
  failures: number
}

/** Local wake-ups and slow fallback retries share one bounded, deduplicated queue. */
export class BlockedMovement {
  private waiting = new Map<UnitEntity, WaitingMove>()
  private buckets = new Map<string, Set<UnitEntity>>()
  private queue = new Set<UnitEntity>()
  private task: number | null = null
  private taskScheduler: SchedulerLike | null = null
  private nextFallbackScan = 0
  private sequence = 0
  private destroyed = false

  constructor(private getScheduler: () => SchedulerLike | null | undefined) {}

  wait(unit: UnitEntity, retry: () => void): boolean {
    const scheduler = this.getScheduler()
    if (this.destroyed || !scheduler || !unit.dest) return false
    if (this.waiting.has(unit)) return true
    const now = scheduler.elapsedMs
    const keys = new Set<string>()
    for (const point of [unit, unit.dest]) {
      for (
        let i = Math.floor((point.i - WAKE_RADIUS) / BUCKET_SIZE);
        i <= Math.floor((point.i + WAKE_RADIUS) / BUCKET_SIZE);
        i++
      ) {
        for (
          let j = Math.floor((point.j - WAKE_RADIUS) / BUCKET_SIZE);
          j <= Math.floor((point.j + WAKE_RADIUS) / BUCKET_SIZE);
          j++
        ) {
          keys.add(`${i},${j}`)
        }
      }
    }
    this.waiting.set(unit, {
      dest: unit.dest,
      retry,
      keys,
      nextAllowedAt: now + MIN_RETRY_DELAY,
      fallbackAt: now + FALLBACK_DELAY + (this.sequence++ % 5) * PUMP_INTERVAL,
      failures: 0,
    })
    for (const key of keys) {
      let bucket = this.buckets.get(key)
      if (!bucket) this.buckets.set(key, (bucket = new Set()))
      bucket.add(unit)
    }
    this.schedule()
    return true
  }

  cancel(unit: UnitEntity): void {
    const entry = this.waiting.get(unit)
    if (!entry) return
    for (const key of entry.keys) {
      const bucket = this.buckets.get(key)
      bucket?.delete(unit)
      if (!bucket?.size) this.buckets.delete(key)
    }
    this.waiting.delete(unit)
    this.queue.delete(unit)
    if (!this.waiting.size && this.task !== null) {
      this.taskScheduler?.remove(this.task)
      this.task = null
      this.taskScheduler = null
    }
  }

  spaceAvailable(i: number, j: number): void {
    const bucket = this.buckets.get(`${Math.floor(i / BUCKET_SIZE)},${Math.floor(j / BUCKET_SIZE)}`)
    for (const unit of bucket ?? []) {
      const dest = this.waiting.get(unit)?.dest
      if (
        [unit, dest].some(
          point => point && Math.abs(point.i - i) <= WAKE_RADIUS && Math.abs(point.j - j) <= WAKE_RADIUS
        )
      ) {
        this.queue.add(unit)
      }
    }
  }

  private schedule(): void {
    const scheduler = this.getScheduler()
    if (this.destroyed || this.task !== null || !this.waiting.size || !scheduler) return
    this.taskScheduler = scheduler
    // Chained one-shots cannot catch up repeatedly in a single long frame.
    this.task = scheduler.addOneShot(
      () => {
        this.task = null
        this.taskScheduler = null
        this.pump(scheduler.elapsedMs)
        this.schedule()
      },
      PUMP_INTERVAL,
      'unit.blockedMoves'
    )
  }

  private pump(now: number): void {
    if (now >= this.nextFallbackScan) {
      this.nextFallbackScan = now + MIN_RETRY_DELAY
      for (const [unit, entry] of this.waiting) {
        if (now >= entry.fallbackAt) this.queue.add(unit)
      }
    }
    const startedAt = performance.now()
    let attempts = 0
    for (const unit of this.queue) {
      const entry = this.waiting.get(unit)
      if (!entry) {
        this.queue.delete(unit)
        continue
      }
      if (
        unit.isDead ||
        unit.isDestroyed ||
        unit.loadedInTransport ||
        unit.action ||
        unit.dest !== entry.dest ||
        unit.path?.length
      ) {
        this.cancel(unit)
        continue
      }
      if (now < entry.nextAllowedAt) continue
      this.queue.delete(unit)
      entry.nextAllowedAt = now + MIN_RETRY_DELAY
      entry.failures++
      entry.fallbackAt = now + Math.min(MAX_FALLBACK_DELAY, FALLBACK_DELAY * 2 ** Math.min(entry.failures, 3))
      entry.retry()
      if (this.waiting.get(unit) === entry && (unit.path?.length || unit.dest !== entry.dest || unit.action)) {
        this.cancel(unit)
      }
      if (++attempts >= MAX_RETRIES_PER_PUMP || performance.now() - startedAt >= PUMP_BUDGET_MS) break
    }
  }

  destroy(): void {
    this.destroyed = true
    if (this.task !== null) this.taskScheduler?.remove(this.task)
    this.task = null
    this.taskScheduler = null
    this.waiting.clear()
    this.buckets.clear()
    this.queue.clear()
  }
}
