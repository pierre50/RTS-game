/** An order's last observation, never a reference to a live entity. */
export interface TargetMemory {
  label: string
  family: string
  type: string
  action: string
  i: number
  j: number
  x: number
  y: number
  size: number
  isDead?: boolean
  isDestroyed?: boolean
  quantity?: number
  hitPoints?: number
}

export interface ObservedTarget {
  label: string
  i: number
  j: number
  x?: number
  y?: number
  size?: number
  isDead?: boolean
  isDestroyed?: boolean
  quantity?: number
  hitPoints?: number
}
