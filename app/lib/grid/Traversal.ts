type Position = { i: number; j: number }
const DI = [-1, 1, 0, 0]
const DJ = [0, 0, -1, 1]

/** Reuses traversal storage while preserving the original cardinal BFS order and cap. */
export class GridTraversal<T extends Position> {
  private visited = new Set<number>()
  private queue: T[] = []
  private distances: number[] = []

  search(
    grid: T[][],
    start: T,
    cap: number,
    passable: (cell: T | undefined) => boolean,
    goal?: T,
    stopOnDiscovery = false
  ) {
    const key = (cell: T) => {
      const sum = cell.i + cell.j
      return (sum * (sum + 1)) / 2 + cell.j
    }
    const { visited, queue, distances } = this
    visited.add(key(start))
    queue.push(start)
    distances.push(0)
    try {
      for (let index = 0; index < queue.length && visited.size < cap; index++) {
        const cell = queue[index]
        const distance = distances[index]
        if (!stopOnDiscovery && cell === goal) return { found: true, distance, visited: visited.size }
        for (let direction = 0; direction < 4; direction++) {
          const neighbour = grid[cell.i + DI[direction]]?.[cell.j + DJ[direction]]
          if (!passable(neighbour) || !neighbour) continue
          const id = key(neighbour)
          if (visited.has(id)) continue
          if (stopOnDiscovery && neighbour === goal)
            return { found: true, distance: distance + 1, visited: visited.size }
          visited.add(id)
          queue.push(neighbour)
          distances.push(distance + 1)
        }
      }
      return { found: false, distance: Infinity, visited: visited.size }
    } finally {
      visited.clear()
      queue.length = 0
      distances.length = 0
    }
  }
}
