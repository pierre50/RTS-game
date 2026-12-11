import { cellIsDiag, instancesDistance } from '../lib/maths'

export const PATH_SEARCH_MARGIN = 10

let pathStamp = 0

type PathCell = {
  _f?: number
  _g?: number
  _h?: number
  _prev?: PathCell | null
  _ps?: number
  _openStamp?: number
  _closedStamp?: number
  category?: string
  i: number
  j: number
  solid?: boolean
  waterBorder?: boolean
}

type PathGrid<TCell extends PathCell = PathCell> = Array<Array<TCell | undefined> | undefined>
const heapNodes: PathCell[] = []
const heapScores: number[] = []

function heapPush(f: number, node: PathCell): void {
  let i = heapNodes.length
  heapNodes.push(node)
  heapScores.push(f)
  while (i > 0) {
    const parent = (i - 1) >> 1
    if (heapScores[parent] <= f) break
    heapNodes[i] = heapNodes[parent]
    heapScores[i] = heapScores[parent]
    i = parent
  }
  heapNodes[i] = node
  heapScores[i] = f
}

function heapPop(): PathCell {
  const top = heapNodes[0]
  const last = heapNodes.pop()!
  const lastScore = heapScores.pop()!
  if (heapNodes.length) {
    let i = 0
    heapNodes[0] = last
    heapScores[0] = lastScore
    while (true) {
      const l = 2 * i + 1
      const r = l + 1
      let s = i
      if (l < heapNodes.length && heapScores[l] < heapScores[s]) s = l
      if (r < heapNodes.length && heapScores[r] < heapScores[s]) s = r
      if (s === i) break
      heapNodes[i] = heapNodes[s]
      heapScores[i] = heapScores[s]
      heapNodes[s] = last
      heapScores[s] = lastScore
      i = s
    }
  }
  return top
}

type PathInstance = {
  category?: string
  i: number
  j: number
}

type PathMap<TCell extends PathCell = PathCell> = {
  context?: {
    performance?: {
      record: (name: string, duration: number) => void
    }
  }
  grid: PathGrid<TCell>
  size?: number
}

export function findInstancePath<TCell extends PathCell>(
  instance: PathInstance,
  x: number,
  y: number,
  map: PathMap<TCell>
): TCell[] {
  const startedAt = performance.now()
  const end = map.grid[x]?.[y]
  const start = map.grid[instance.i]?.[instance.j]
  if (!start || !end) return []
  const boat = instance.category === 'Boat'
  const reachable = (cell?: PathCell): cell is PathCell =>
    !!cell && !cell.solid && (boat ? cell.category === 'Water' || !!cell.waterBorder : cell.category !== 'Water')

  try {
    // The start is normally occupied by the moving unit.
    if (start === end || !reachable(end)) return []
    const mapSize = map.size ?? map.grid.length - 1
    const minX = Math.max(Math.min(start.i, end.i) - PATH_SEARCH_MARGIN, 0)
    const maxX = Math.min(Math.max(start.i, end.i) + PATH_SEARCH_MARGIN, mapSize)
    const minY = Math.max(Math.min(start.j, end.j) - PATH_SEARCH_MARGIN, 0)
    const maxY = Math.min(Math.max(start.j, end.j) + PATH_SEARCH_MARGIN, mapSize)
    const stamp = ++pathStamp

    function initCell(cell: PathCell): void {
      if (cell._ps === stamp) return
      cell._ps = stamp
      cell._g = Infinity
      cell._h = 0
      cell._f = Infinity
      cell._prev = null
    }

    initCell(start)
    initCell(end)
    start._g = 0
    start._h = instancesDistance(start, end)
    start._f = start._h
    start._openStamp = stamp
    heapPush(start._f, start)

    while (heapNodes.length) {
      const pushedF = heapScores[0]
      const current = heapPop()
      if (pushedF !== current._f || current._closedStamp === stamp) continue
      if (current === end) {
        const path: TCell[] = []
        let cell: PathCell = current
        while (cell._prev) {
          path.push(cell as TCell)
          cell = cell._prev
        }
        return path
      }
      current._openStamp = 0
      current._closedStamp = stamp

      // Preserve dx/dy order, costs and heap tie breaking: all affect routes.
      for (let dx = -1; dx <= 1; dx++) {
        const i = current.i + dx
        if (i < minX || i > maxX) continue
        const row = map.grid[i]
        if (!row) continue
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) continue
          const j = current.j + dy
          if (j < minY || j > maxY) continue
          const neighbour = row[j]
          if (!neighbour) continue
          initCell(neighbour)
          const validDiag =
            !cellIsDiag(current, neighbour) ||
            (reachable(map.grid[current.i]?.[neighbour.j]) && reachable(map.grid[neighbour.i]?.[current.j]))
          if (neighbour._closedStamp === stamp || !reachable(neighbour) || !validDiag) continue
          const tempG = (current._g ?? Infinity) + instancesDistance(neighbour, current)
          if (neighbour._openStamp !== stamp) {
            neighbour._g = tempG
            neighbour._h = instancesDistance(neighbour, end)
            neighbour._f = tempG + neighbour._h
            neighbour._prev = current
            neighbour._openStamp = stamp
            heapPush(neighbour._f, neighbour)
          } else if (tempG < (neighbour._g ?? Infinity)) {
            neighbour._g = tempG
            neighbour._f = tempG + (neighbour._h ?? 0)
            neighbour._prev = current
            heapPush(neighbour._f, neighbour)
          }
        }
      }
    }
    return []
  } finally {
    // Release cells and their map even when a command finishes early or throws.
    heapNodes.length = 0
    heapScores.length = 0
    map.context?.performance?.record('pathfinding', performance.now() - startedAt)
  }
}
