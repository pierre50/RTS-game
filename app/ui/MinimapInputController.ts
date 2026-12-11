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
  private toggleMediaQuery?: MediaQueryList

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

    menu.toggle = document.createElement('button')
    menu.toggle.type = 'button'
    menu.toggle.className = 'toggle hud-icon-btn ui-btn'
    menu.toggle.setAttribute('aria-label', 'Toggle bottom bar')
    this.updateToggleIcon()
    menu.toggle.addEventListener('pointerdown', this.onTogglePointerDown)
    this.toggleMediaQuery = window.matchMedia('(pointer: coarse), (max-width: 800px) and (max-height: 600px)')
    this.toggleMediaQuery.addEventListener('change', this.updateToggleVisibility)
    this.updateToggleVisibility()
  }

  private updateToggleVisibility = (): void => {
    const { menu } = this
    if (!menu.toggle) return
    if (this.toggleMediaQuery?.matches) {
      menu.gameHud.appendChild(menu.toggle)
    } else {
      menu.toggle.remove()
      // Keep the bottom bar accessible when its toggle disappears on desktop.
      menu.toggled = false
      menu.bottombar.classList.remove('hidden')
    }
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

  onTogglePointerDown = (evt: Event): void => {
    evt.preventDefault()
    const { menu } = this
    menu.toggled = !menu.toggled
    this.updateToggleIcon()
    menu.bottombar.classList.toggle('hidden', menu.toggled)
    evt.stopPropagation()
  }

  updateToggleIcon(): void {
    if (this.menu.toggle) this.menu.toggle.textContent = 'M'
  }

  getMinimapPointer(evt: PointerEvent): { x: number; y: number } {
    const rect = (evt.target as HTMLElement).getBoundingClientRect()
    const minimapFactor = this.menu.minimapManager.getMinimapFactor()
    return {
      x: (evt.clientX - rect.left - rect.width / 2) * minimapFactor,
      y: (evt.clientY - rect.top - 3) * minimapFactor,
    }
  }

  moveCameraFromMinimap(evt: PointerEvent, controls: ControlsLike): void {
    const { x, y } = this.getMinimapPointer(evt)
    controls.setCamera?.(x, y)
  }

  destroy(): void {
    clearTimeout(this.mouseHoldTimeout ?? undefined)
    this.toggleMediaQuery?.removeEventListener('change', this.updateToggleVisibility)
    this.menu.bottombarMap?.removeEventListener('pointerdown', this.onPointerDown)
    this.menu.bottombarMap?.removeEventListener('pointermove', this.onPointerMove)
    this.menu.bottombarMap?.removeEventListener('pointerup', this.onPointerUp)
    this.menu.bottombarMap?.removeEventListener('pointercancel', this.onPointerCancel)
    this.menu.toggle?.removeEventListener('pointerdown', this.onTogglePointerDown)
    this.menu.toggle?.remove()
  }
}
