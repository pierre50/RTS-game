type Position = { i: number; j: number }
type Entry<T> = { value: T; order: number }
type Bucket<T> = { i: number; j: number; entries: Entry<T>[] }

/** A snapshot index. Build it again when positions or collection membership change. */
export class SpatialIndex<T extends Position> {
  private buckets = new Map<number, Map<number, Bucket<T>>>()
  private occupied: Bucket<T>[] = []

  constructor(
    values: Iterable<T>,
    private size = 8
  ) {
    let order = 0
    for (const value of values) {
      const i = Math.floor(value.i / size)
      const j = Math.floor(value.j / size)
      let row = this.buckets.get(i)
      if (!row) this.buckets.set(i, (row = new Map()))
      let bucket = row.get(j)
      if (!bucket) {
        bucket = { i, j, entries: [] }
        row.set(j, bucket)
        this.occupied.push(bucket)
      }
      bucket.entries.push({ value, order: order++ })
    }
  }

  someNearby(position: Position, radius: number, predicate: (value: T) => boolean): boolean {
    for (
      let i = Math.floor((position.i - radius) / this.size);
      i <= Math.floor((position.i + radius) / this.size);
      i++
    ) {
      const row = this.buckets.get(i)
      if (!row) continue
      for (
        let j = Math.floor((position.j - radius) / this.size);
        j <= Math.floor((position.j + radius) / this.size);
        j++
      ) {
        for (const entry of row.get(j)?.entries || []) {
          if (predicate(entry.value)) return true
        }
      }
    }
    return false
  }

  /** Exact Manhattan neighborhood, retaining insertion order (including ties). */
  nearbyManhattan(position: Position, radius: number): T[] {
    const matches: Entry<T>[] = []
    for (
      let i = Math.floor((position.i - radius) / this.size);
      i <= Math.floor((position.i + radius) / this.size);
      i++
    ) {
      const row = this.buckets.get(i)
      if (!row) continue
      for (
        let j = Math.floor((position.j - radius) / this.size);
        j <= Math.floor((position.j + radius) / this.size);
        j++
      ) {
        for (const entry of row.get(j)?.entries || []) {
          if (Math.abs(entry.value.i - position.i) + Math.abs(entry.value.j - position.j) <= radius) matches.push(entry)
        }
      }
    }
    matches.sort((a, b) => a.order - b.order)
    return matches.map(entry => entry.value)
  }

  bestManhattan(position: Position, extraCost: (value: T) => number = () => 0, maxScore = Infinity): T | null {
    const distanceToBucket = (bucket: Bucket<T>) => {
      const minI = bucket.i * this.size,
        minJ = bucket.j * this.size
      // Use the full continuous bucket as a conservative bound.
      return (
        Math.max(minI - position.i, position.i - minI - this.size, 0) +
        Math.max(minJ - position.j, position.j - minJ - this.size, 0)
      )
    }
    let best: T | null = null
    let bestScore = maxScore
    let bestOrder = Infinity
    const visit = (bucket: Bucket<T>) => {
      for (const { value, order } of bucket.entries) {
        const score = Math.abs(position.i - value.i) + Math.abs(position.j - value.j) + extraCost(value)
        if (score < bestScore || (score === bestScore && Number.isFinite(score) && order < bestOrder)) {
          best = value
          bestScore = score
          bestOrder = order
        }
      }
    }
    // Seed with the nearest bucket, then prune using the current exact score.
    // Two linear bucket scans avoid allocating and sorting candidates per query.
    let nearest: Bucket<T> | undefined
    let nearestDistance = Infinity
    for (const bucket of this.occupied) {
      const distance = distanceToBucket(bucket)
      if (distance <= maxScore && distance < nearestDistance) {
        nearest = bucket
        nearestDistance = distance
      }
    }
    if (nearest) visit(nearest)
    for (const bucket of this.occupied) {
      if (bucket !== nearest && distanceToBucket(bucket) <= bestScore) visit(bucket)
    }
    return best
  }
}
