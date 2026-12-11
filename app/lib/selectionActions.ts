import { FAMILY_TYPES } from '../constants'
import type { RuntimeEntity } from '../types/entities'
import type { PlayerLike } from '../types/player'

export function canDeleteEntity(entity: RuntimeEntity | null | undefined, player: PlayerLike): entity is RuntimeEntity {
  return Boolean(
    entity &&
    entity.owner === player &&
    (entity.family === FAMILY_TYPES.unit || entity.family === FAMILY_TYPES.building) &&
    !entity.isDead &&
    !entity.isDestroyed &&
    typeof entity.die === 'function'
  )
}

export function deletePlayerSelection(player: PlayerLike): void {
  const targets = [...new Set([player.selectedBuilding, player.selectedUnit, ...player.selectedUnits])].filter(
    (entity): entity is RuntimeEntity => canDeleteEntity(entity, player)
  )
  if (!targets.length) return
  player.unselectAll()
  for (const target of targets) {
    if (canDeleteEntity(target, player)) target.die?.()
  }
}
