import { isometricToCartesian } from '../lib'
import { LONG_CLICK_DURATION, MINIMAP_DRAG_THRESHOLD } from '../constants'
import type { ControlsLike, MinimapHostLike } from '../types/context'

type PointerSession = {
  id: number
  startX: number
  startY: number
  dragging: boolean
}

export class MinimapInputController {
  menu: MinimapHostLike
  longClick: boolean
  mouseHoldTimeout: ReturnType<typeof setTimeout> | null
  pointerSession: PointerSession | null

  constructor(menu: MinimapHostLike) {
    this.menu = menu
    this.longClick = false
    this.mouseHoldTimeout = null
    this.pointerSession = null
  }

  bind(): void {
    const { menu } = this
    menu.bottombarMap.addEventListener('pointerdown', this.onPointerDown)
    menu.bottombarMap.addEventListener('pointermove', this.onPointerMove)
    menu.bottombarMap.addEventListener('pointerup', this.onPointerUp)
    menu.bottombarMap.addEventListener('pointercancel', this.onPointerCancel)
  }

  onPointerDown = (evt: PointerEvent): void => {
    const {
      menu: {
        context: { controls },
      },
    } = this
    this.pointerSession = {
      id: evt.pointerId,
      startX: evt.clientX,
      startY: evt.clientY,
      dragging: false,
    }
    ;(evt.currentTarget as Element | null)?.setPointerCapture?.(evt.pointerId)
    this.mouseHoldTimeout = setTimeout(() => {
      if (!this.pointerSession || this.pointerSession.dragging) return
      this.longClick = true
      this.moveCameraFromMinimap(evt, controls)
    }, LONG_CLICK_DURATION)
  }

  onPointerMove = (evt: PointerEvent): void => {
    const {
      menu: {
        context: { controls },
      },
    } = this
    if (!this.pointerSession || evt.pointerId !== this.pointerSession.id) return

    const movedX = Math.abs(evt.clientX - this.pointerSession.startX)
    const movedY = Math.abs(evt.clientY - this.pointerSession.startY)
    if (!this.pointerSession.dragging && Math.max(movedX, movedY) >= MINIMAP_DRAG_THRESHOLD) {
      this.pointerSession.dragging = true
      clearTimeout(this.mouseHoldTimeout ?? undefined)
    }

    if (this.pointerSession.dragging || this.longClick) {
      this.longClick = true
      this.moveCameraFromMinimap(evt, controls)
    }
  }

  onPointerUp = (evt: PointerEvent): void => {
    const {
      menu: {
        context: { player, controls, map },
      },
    } = this
    clearTimeout(this.mouseHoldTimeout ?? undefined)
    if (!this.pointerSession || evt.pointerId !== this.pointerSession.id) return
    const wasDrag = this.pointerSession.dragging
    this.pointerSession = null
    ;(evt.currentTarget as Element | null)?.releasePointerCapture?.(evt.pointerId)

    if (controls.mouseRectangle || wasDrag || this.longClick) {
      this.longClick = false
      return
    }
    this.longClick = false
    const { x, y } = this.getMinimapPointer(evt)

    if (controls.mouseBuilding) {
      controls.setCamera?.(x, y)
      return
    }

    if (player?.selectedUnits?.length) {
      const pos = isometricToCartesian(x, y)
      const i = Math.min(Math.max(pos[0], 0), map.size)
      const j = Math.min(Math.max(pos[1], 0), map.size)
      if (map.grid[i] && map.grid[i][j]) {
        controls.sendUnits?.(map.grid[i][j])
      }
    } else {
      controls.setCamera?.(x, y)
    }
  }

  onPointerCancel = (): void => {
    clearTimeout(this.mouseHoldTimeout ?? undefined)
    this.longClick = false
    this.pointerSession = null
  }

  getMinimapPointer(evt: PointerEvent): { x: number; y: number } {
    const rect = this.menu.bottombarMap.getBoundingClientRect()
    const { factor, translate } = this.menu.minimapManager.getMinimapParams()
    const canvas = this.menu.cameraMinimap
    return {
      x: (((evt.clientX - rect.left) * canvas.width) / rect.width - 2 * translate) * factor,
      y: (((evt.clientY - rect.top) * canvas.height) / rect.height) * factor,
    }
  }

  moveCameraFromMinimap(evt: PointerEvent, controls: ControlsLike): void {
    const { x, y } = this.getMinimapPointer(evt)
    controls.setCamera?.(x, y)
  }

  destroy(): void {
    clearTimeout(this.mouseHoldTimeout ?? undefined)
    this.menu.bottombarMap?.removeEventListener('pointerdown', this.onPointerDown)
    this.menu.bottombarMap?.removeEventListener('pointermove', this.onPointerMove)
    this.menu.bottombarMap?.removeEventListener('pointerup', this.onPointerUp)
    this.menu.bottombarMap?.removeEventListener('pointercancel', this.onPointerCancel)
  }
}
