// Frozen traversal rules, including cap boundaries and discovery order.
const NAVAL_WATER_CLUSTER_SCAN_CAP = 80
const NAVAL_WATER_REACHABILITY_SCAN_CAP = 320
export class ReferenceNavigation {
  isWaterCell(cell?: RuntimeCell | null): cell is RuntimeCell {
    return !!cell && cell.category === 'Water' && !cell.border
  }

  isOpenWaterCell(cell?: RuntimeCell | null): cell is RuntimeCell {
    return this.isWaterCell(cell) && !cell.solid
  }

  getWaterClusterSize(
    startCell: RuntimeCell | undefined,
    grid: RuntimeCell[][],
    cap: number = NAVAL_WATER_CLUSTER_SCAN_CAP
  ): number {
    if (!this.isWaterCell(startCell)) return 0

    const visited = new Set<string>()
    const queue = [startCell]
    visited.add(`${startCell.i}:${startCell.j}`)

    for (let index = 0; index < queue.length && visited.size < cap; index++) {
      const cell = queue[index]
      const neighbors = [
        grid[cell.i - 1]?.[cell.j],
        grid[cell.i + 1]?.[cell.j],
        grid[cell.i]?.[cell.j - 1],
        grid[cell.i]?.[cell.j + 1],
      ]

      for (const neighbor of neighbors) {
        if (!this.isWaterCell(neighbor)) continue
        const key = `${neighbor.i}:${neighbor.j}`
        if (visited.has(key)) continue
        visited.add(key)
        queue.push(neighbor)
      }
    }

    return visited.size
  }

  isLandPassable(cell?: RuntimeCell | null): cell is RuntimeCell {
    return !!cell && cell.category !== 'Water' && !cell.waterBorder && !cell.border
  }

  getLandAccessDiagnostic(a: AIGridPosition | null, b: AIGridPosition | null): AILandAccessDiagnostic {
    const { map } = this.ai.context
    if (!a || !b) {
      return { reachable: true, reason: 'missing_target', distance: 0, visited: 0 }
    }
    const start = map.grid[Math.round(a.i)]?.[Math.round(a.j)]
    const goal = map.grid[Math.round(b.i)]?.[Math.round(b.j)]
    if (!this.isLandPassable(start) || !this.isLandPassable(goal)) {
      return { reachable: false, reason: 'invalid_land_anchor', distance: Infinity, visited: 0 }
    }

    const queue = [{ cell: start, distance: 0 }]
    const visited = new Set<string>([`${start.i}:${start.j}`])
    const maxVisited = Math.min((map.size + 1) ** 2, 18000)

    for (let index = 0; index < queue.length && visited.size < maxVisited; index++) {
      const { cell, distance } = queue[index]
      if (cell === goal) {
        return { reachable: true, reason: 'land_path', distance, visited: visited.size }
      }
      const neighbors = [
        map.grid[cell.i - 1]?.[cell.j],
        map.grid[cell.i + 1]?.[cell.j],
        map.grid[cell.i]?.[cell.j - 1],
        map.grid[cell.i]?.[cell.j + 1],
      ]
      for (const neighbor of neighbors) {
        if (!this.isLandPassable(neighbor)) continue
        const key = `${neighbor.i}:${neighbor.j}`
        if (visited.has(key)) continue
        visited.add(key)
        queue.push({ cell: neighbor, distance: distance + 1 })
      }
    }

    return {
      reachable: false,
      reason: visited.size >= maxVisited ? 'land_search_cap' : 'no_land_path',
      distance: Infinity,
      visited: visited.size,
    }
  }

  isReachableWaterTarget(
    source: AIGridPosition,
    target: AIGridPosition,
    cap: number = NAVAL_WATER_REACHABILITY_SCAN_CAP
  ): boolean {
    const grid = this.ai.context.map.grid
    const startCell = grid[source.i]?.[source.j]
    const targetCell = grid[target.i]?.[target.j]
    if (!this.isWaterCell(startCell) || !this.isWaterCell(targetCell)) return false
    if (startCell === targetCell) return true

    const targetKey = `${targetCell.i}:${targetCell.j}`
    const visited = new Set<string>([`${startCell.i}:${startCell.j}`])
    const queue = [startCell]

    for (let index = 0; index < queue.length && visited.size < cap; index++) {
      const cell = queue[index]
      const neighbors = [
        grid[cell.i - 1]?.[cell.j],
        grid[cell.i + 1]?.[cell.j],
        grid[cell.i]?.[cell.j - 1],
        grid[cell.i]?.[cell.j + 1],
      ]

      for (const neighbor of neighbors) {
        if (!this.isOpenWaterCell(neighbor) && neighbor !== targetCell) continue
        const key = `${neighbor.i}:${neighbor.j}`
        if (visited.has(key)) continue
        if (key === targetKey) return true
        visited.add(key)
        queue.push(neighbor)
      }
    }

    return false
  }
}
