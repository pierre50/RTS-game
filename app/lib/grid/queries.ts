import { instancesDistance } from '../maths'
import { getInstanceClosestFreeCellPath, type GameMap } from './movement'
import type { GridCell, GridInstanceLike } from '../../types/grid'

type Candidate<TInstance extends GridInstanceLike> = {
  distance: number
  instance: TInstance
}

type InstanceWithPath<TInstance extends GridInstanceLike, TCell extends GridCell = GridCell> = {
  instance: TInstance
  path: TCell[]
}

function insertCandidate<TInstance extends GridInstanceLike>(
  candidates: Array<Candidate<TInstance>>,
  candidate: Candidate<TInstance>,
  maxCandidates: number
): void {
  let index = candidates.findIndex(item => candidate.distance < item.distance)
  if (index === -1) index = candidates.length
  candidates.splice(index, 0, candidate)
  if (candidates.length > maxCandidates) {
    candidates.length = maxCandidates
  }
}

function isGameMap<TCell extends GridCell>(parent: unknown): parent is GameMap<TCell> {
  return Boolean(parent && typeof parent === 'object' && Array.isArray((parent as Partial<GameMap<TCell>>).grid))
}

export function getClosestInstance<TInstance extends GridInstanceLike>(
  instance: GridInstanceLike,
  instances: Iterable<TInstance>
): TInstance | false {
  let closestInstance: TInstance | null = null
  let closestDistance = Infinity

  for (const targetInstance of instances) {
    const distance = instancesDistance(instance, targetInstance)

    if (distance < closestDistance) {
      closestDistance = distance
      closestInstance = targetInstance
    }
  }

  return closestInstance || false
}

export function getClosestInstanceWithPath<TInstance extends GridInstanceLike, TCell extends GridCell = GridCell>(
  instance: GridInstanceLike,
  instances: Iterable<TInstance>,
  maxCandidates = 6,
  canActFromHere?: (target: TInstance) => boolean
): InstanceWithPath<TInstance, TCell> | null {
  if (!isGameMap<TCell>(instance.parent)) return null
  const map = instance.parent

  const candidates: Array<Candidate<TInstance>> = []
  let availableHere: Candidate<TInstance> | null = null
  for (const target of instances) {
    const distance = Math.abs(instance.i - target.i) + Math.abs(instance.j - target.j)
    // An empty path is a valid result only when the caller can already act.
    // Check every target before limiting the more expensive path searches.
    if (canActFromHere?.(target) && (!availableHere || distance < availableHere.distance)) {
      availableHere = { instance: target, distance }
    }
    insertCandidate(
      candidates,
      {
        instance: target,
        distance,
      },
      maxCandidates
    )
  }
  if (availableHere) return { instance: availableHere.instance, path: [] }

  let closest: InstanceWithPath<TInstance, TCell> | null = null

  for (const candidate of candidates) {
    if (closest && candidate.distance >= closest.path.length) break

    const path = getInstanceClosestFreeCellPath<TCell>(instance, candidate.instance, map)
    if (path.length && (!closest || path.length < closest.path.length)) {
      closest = { instance: candidate.instance, path }
    }
  }

  return closest
}
