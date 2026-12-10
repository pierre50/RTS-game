import type { Bounds } from '../../types/geometry'
import { rectangleIntersectsViewport } from './chunkCulling'

/** Distribute in source order, including closed edges and overlapping fractional tiles. */
export function partitionBounds<T extends { bounds: Bounds }>(draws: T[], areas: Bounds[]): T[][] {
  const result: T[][] = areas.map(() => [])
  if (!areas.length) return result
  const width = Math.max(1, Math.min(...areas.map(area => area.width)))
  const height = Math.max(1, Math.min(...areas.map(area => area.height)))
  const buckets = new Map<number, Map<number, number[]>>()
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity
  const viewports = areas.map(area => ({
    visibleLeft: area.minX,
    visibleTop: area.minY,
    visibleWidth: area.width,
    visibleHeight: area.height,
  }))
  areas.forEach((area, index) => {
    const left = Math.floor(area.minX / width),
      right = Math.floor((area.minX + area.width) / width)
    const top = Math.floor(area.minY / height),
      bottom = Math.floor((area.minY + area.height) / height)
    minX = Math.min(minX, left)
    maxX = Math.max(maxX, right)
    minY = Math.min(minY, top)
    maxY = Math.max(maxY, bottom)
    for (let x = left; x <= right; x++) {
      let column = buckets.get(x)
      if (!column) buckets.set(x, (column = new Map()))
      for (let y = top; y <= bottom; y++) {
        let entries = column.get(y)
        if (!entries) column.set(y, (entries = []))
        entries.push(index)
      }
    }
  })
  const seen = new Int32Array(areas.length).fill(-1)
  draws.forEach((draw, order) => {
    const left = Math.max(minX, Math.floor(draw.bounds.minX / width))
    const right = Math.min(maxX, Math.floor((draw.bounds.minX + draw.bounds.width) / width))
    const top = Math.max(minY, Math.floor(draw.bounds.minY / height))
    const bottom = Math.min(maxY, Math.floor((draw.bounds.minY + draw.bounds.height) / height))
    for (let x = left; x <= right; x++) {
      const column = buckets.get(x)
      if (!column) continue
      for (let y = top; y <= bottom; y++) {
        const entries = column.get(y)
        if (!entries) continue
        for (const index of entries) {
          if (seen[index] === order) continue
          seen[index] = order
          if (rectangleIntersectsViewport(draw.bounds, viewports[index])) result[index].push(draw)
        }
      }
    }
  })
  return result
}
