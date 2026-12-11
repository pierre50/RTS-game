import { pointInRectangle, pointIsBetweenTwoPoint } from '../lib'
import { CELL_HEIGHT, CELL_WIDTH } from '../constants'
import { getCameraZoom } from '../lib/settings'
import type { RuntimeCell, RuntimeMap } from '../types/map'
import type { Viewport } from '../types/geometry'
import type { VisionGridLike } from '../types/player'

type Point = { x: number; y: number }
type CameraDirection = 'left' | 'right' | 'up' | 'down'
type CameraContext = {
  app: {
    screen: {
      width: number
      height: number
    }
  }
  map: RuntimeMap
  menu?: {
    updateCameraMiniMap?(): void
  } | null
  player?: {
    views?: VisionGridLike
    unselectAll?: () => void
  } | null
  performance?: {
    record(name: string, value: number): void
  } | null
}
type MouseMoveState = {
  dir: CameraDirection[]
  calcs: Record<CameraDirection, number>
}

export class CameraController {
  context: CameraContext
  camera: { x: number; y: number }
  visibleCells: Set<RuntimeCell>
  mouseMoveState: MouseMoveState | null
  _rafPending: boolean
  private coverageStamps = new Uint32Array(0)
  private coverageRevision = 0
  private coveredCells?: {
    grid: RuntimeMap['grid']
    size: number
    originI: number
    originJ: number
    columns: number
    rows: number
    coordinates: number[]
    references: Array<RuntimeCell | undefined>
    cells: Set<RuntimeCell>
  }
  private viewportCache?: {
    x: number
    y: number
    width: number
    height: number
    viewport: Viewport & { zoom: number; offsetX: number; offsetY: number }
  }

  constructor(context: CameraContext) {
    this.context = context
    this.camera = {
      x: 0,
      y: 0,
    }
    this.visibleCells = new Set()
    this.mouseMoveState = null
    this._rafPending = false
  }

  getCameraDiamondBounds(): { A: Point; B: Point; D: Point; C: Point } {
    const { map } = this.context
    return {
      A: { x: CELL_WIDTH / 2 - this.camera.x, y: -this.camera.y },
      B: {
        x: CELL_WIDTH / 2 - (map.size * CELL_WIDTH) / 2 - this.camera.x,
        y: (map.size * CELL_HEIGHT) / 2 - this.camera.y,
      },
      D: {
        x: CELL_WIDTH / 2 + (map.size * CELL_WIDTH) / 2 - this.camera.x,
        y: (map.size * CELL_HEIGHT) / 2 - this.camera.y,
      },
      C: { x: CELL_WIDTH / 2 - this.camera.x, y: map.size * CELL_HEIGHT - this.camera.y },
    }
  }

  scheduleVisibleCellsUpdate(): void {
    if (this._rafPending) return
    this._rafPending = true
    requestAnimationFrame(() => {
      this._rafPending = false
      this.updateVisibleCells()
    })
  }

  getViewportRect(): Viewport & { zoom: number; offsetX: number; offsetY: number } {
    const {
      context: { app },
    } = this
    const zoom = getCameraZoom()
    const cached = this.viewportCache
    if (
      cached &&
      cached.x === this.camera.x &&
      cached.y === this.camera.y &&
      cached.width === app.screen.width &&
      cached.height === app.screen.height &&
      cached.viewport.zoom === zoom
    )
      return cached.viewport
    const offsetX = (app.screen.width * (1 - zoom)) / 2
    const offsetY = (app.screen.height * (1 - zoom)) / 2

    const viewport = {
      zoom,
      offsetX,
      offsetY,
      visibleLeft: this.camera.x - offsetX / zoom,
      visibleTop: this.camera.y - offsetY / zoom,
      visibleWidth: app.screen.width / zoom,
      visibleHeight: app.screen.height / zoom,
    }
    this.viewportCache = {
      x: this.camera.x,
      y: this.camera.y,
      width: app.screen.width,
      height: app.screen.height,
      viewport,
    }
    return viewport
  }

  clampWorldPointToMap(x: number, y: number): { x: number; y: number } {
    const { map } = this.context
    const gridX = (x / (CELL_WIDTH / 2) + y / (CELL_HEIGHT / 2)) / 2
    const gridY = (y / (CELL_HEIGHT / 2) - x / (CELL_WIDTH / 2)) / 2
    const clampedX = Math.min(Math.max(gridX, 0), map.size)
    const clampedY = Math.min(Math.max(gridY, 0), map.size)
    return {
      x: ((clampedX - clampedY) * CELL_WIDTH) / 2,
      y: ((clampedX + clampedY) * CELL_HEIGHT) / 2,
    }
  }

  clampCameraToMap(): void {
    const {
      context: { app },
    } = this
    const center = this.clampWorldPointToMap(
      this.camera.x + app.screen.width / 2,
      this.camera.y + app.screen.height / 2
    )
    this.camera.x = center.x - app.screen.width / 2
    this.camera.y = center.y - app.screen.height / 2
  }

  move(dir: CameraDirection | string, moveSpeed: number, isSpeedDivided: boolean, deltaScale = 1): void {
    /**
     *  /A\
     * /   \
     *B     D
     * \   /
     *  \C/
     */

    const {
      context: { map, app, menu },
    } = this

    const dividedSpeed = isSpeedDivided ? 1.5 : 1
    const speed = ((moveSpeed || 20) / dividedSpeed) * deltaScale
    const { A, B, C, D } = this.getCameraDiamondBounds()
    const cameraCenter = {
      x: app.screen.width / 2,
      y: app.screen.height / 2,
    }
    const prevX = this.camera.x
    const prevY = this.camera.y

    if (dir === 'left') {
      if (cameraCenter.x - 100 > B.x && pointIsBetweenTwoPoint(A, B, cameraCenter, 50)) {
        this.camera.y += speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x -= speed
      } else if (cameraCenter.x - 100 > B.x && pointIsBetweenTwoPoint(B, C, cameraCenter, 50)) {
        this.camera.y -= speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x -= speed
      } else if (cameraCenter.x - 100 > B.x) {
        this.camera.x -= speed
      }
    } else if (dir === 'right') {
      if (cameraCenter.x + 100 < D.x && pointIsBetweenTwoPoint(A, D, cameraCenter, 50)) {
        this.camera.y += speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x += speed
      } else if (cameraCenter.x + 100 < D.x && pointIsBetweenTwoPoint(D, C, cameraCenter, 50)) {
        this.camera.y -= speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x += speed
      } else if (cameraCenter.x + 100 < D.x) {
        this.camera.x += speed
      }
    }
    if (dir === 'up') {
      if (cameraCenter.y - 50 > A.y && pointIsBetweenTwoPoint(A, B, cameraCenter, 50)) {
        this.camera.y -= speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x += speed
      } else if (cameraCenter.y - 50 > A.y && pointIsBetweenTwoPoint(A, D, cameraCenter, 50)) {
        this.camera.y -= speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x -= speed
      } else if (cameraCenter.y - 50 > A.y) {
        this.camera.y -= speed
      }
    } else if (dir === 'down') {
      if (cameraCenter.y + 50 < C.y && pointIsBetweenTwoPoint(D, C, cameraCenter, 50)) {
        this.camera.y += speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x -= speed
      } else if (cameraCenter.y + 50 < C.y && pointIsBetweenTwoPoint(B, C, cameraCenter, 50)) {
        this.camera.y += speed / (CELL_WIDTH / CELL_HEIGHT)
        this.camera.x += speed
      } else if (cameraCenter.y + 100 < C.y) {
        this.camera.y += speed
      }
    }

    if (this.camera.x === prevX && this.camera.y === prevY) return

    this.clampCameraToMap()
    menu?.updateCameraMiniMap?.()
    map.setCoordinate(-this.camera.x, -this.camera.y)
    this.scheduleVisibleCellsUpdate()
  }

  moveWithMouse(evt: { pageX: number; pageY: number }): void {
    const dir: CameraDirection[] = []
    const mouse = {
      x: evt.pageX,
      y: evt.pageY,
    }
    const coef = 1
    const moveDist = 10

    const calcs = {
      left: (0 + moveDist - mouse.x) * coef,
      right: (mouse.x - (window.innerWidth - moveDist)) * coef,
      up: (0 + moveDist - mouse.y) * coef,
      down: (mouse.y - (window.innerHeight - moveDist)) * coef,
    }
    if (mouse.x >= 0 && mouse.x <= 0 + moveDist && mouse.y >= 0 && mouse.y <= window.innerHeight) {
      dir.push('left')
    } else if (
      mouse.x > window.innerWidth - moveDist &&
      mouse.x <= window.innerWidth &&
      mouse.y >= 0 &&
      mouse.y <= window.innerHeight
    ) {
      dir.push('right')
    }
    if (mouse.x >= 0 && mouse.x <= window.innerWidth && mouse.y >= 0 && mouse.y <= 0 + moveDist) {
      dir.push('up')
    } else if (
      mouse.x >= 0 &&
      mouse.x <= window.innerWidth &&
      mouse.y > window.innerHeight - moveDist &&
      mouse.y <= window.innerHeight
    ) {
      dir.push('down')
    }
    this.mouseMoveState = dir.length ? { dir, calcs } : null
  }

  stopMouseMove(): void {
    this.mouseMoveState = null
  }

  updateMouseMove(deltaScale = 1): void {
    if (!this.mouseMoveState) return
    this.mouseMoveState.dir.forEach(dir => {
      this.move(dir, this.mouseMoveState!.calcs[dir], false, deltaScale)
    })
  }

  instanceInCamera(instance: Point): boolean {
    const { visibleLeft, visibleTop, visibleWidth, visibleHeight } = this.getViewportRect()
    return pointInRectangle(instance.x, instance.y, visibleLeft, visibleTop, visibleWidth, visibleHeight)
  }

  getCellOnCamera(callback: (cell: RuntimeCell) => void): void {
    const {
      context: { map },
    } = this

    const { visibleLeft, visibleTop, visibleWidth, visibleHeight } = this.getViewportRect()
    const cameraFloor = {
      x: Math.floor(visibleLeft),
      y: Math.floor(visibleTop),
    }
    const margin = CELL_WIDTH

    const stepX = CELL_WIDTH / 2
    const stepY = CELL_HEIGHT / 2
    const invCW = 1 / CELL_WIDTH
    const invCH = 1 / CELL_HEIGHT
    for (let i = cameraFloor.x - margin; i <= cameraFloor.x + visibleWidth + margin; i += stepX) {
      for (let j = cameraFloor.y - margin; j <= cameraFloor.y + visibleHeight + margin; j += stepY) {
        const x = Math.min(Math.max(Math.round(i * invCW + j * invCH), 0), map.size)
        const y = Math.min(Math.max(Math.round(j * invCH - i * invCW), 0), map.size)
        if (map.grid[x]?.[y]) callback(map.grid[x][y])
      }
    }
  }

  private getCoveredCells(map: RuntimeMap, viewport: Viewport): Set<RuntimeCell> {
    const startX = Math.floor(viewport.visibleLeft - CELL_WIDTH)
    const endX = Math.floor(viewport.visibleLeft + viewport.visibleWidth + CELL_WIDTH)
    const startY = Math.floor(viewport.visibleTop - CELL_WIDTH)
    const endY = Math.floor(viewport.visibleTop + viewport.visibleHeight + CELL_WIDTH)
    // Samples advance by half a grid cell on both axes. Only these integer
    // phases and sample counts affect the rounded cell coordinates.
    const originI = Math.floor(2 * (startX / CELL_WIDTH + startY / CELL_HEIGHT))
    const originJ = Math.floor(2 * (startY / CELL_HEIGHT - startX / CELL_WIDTH))
    const columns = Math.floor((endX - startX) / (CELL_WIDTH / 2)) + 1
    const rows = Math.floor((endY - startY) / (CELL_HEIGHT / 2)) + 1
    let cached = this.coveredCells
    if (
      !cached ||
      cached.grid !== map.grid ||
      cached.size !== map.size ||
      cached.originI !== originI ||
      cached.originJ !== originJ ||
      cached.columns !== columns ||
      cached.rows !== rows
    ) {
      const coordinates: number[] = []
      const references: Array<RuntimeCell | undefined> = []
      const cells = new Set<RuntimeCell>()
      const cellCount = (map.size + 1) * (map.size + 1)
      if (this.coverageStamps.length !== cellCount) this.coverageStamps = new Uint32Array(cellCount)
      this.coverageRevision = (this.coverageRevision + 1) >>> 0
      if (!this.coverageRevision) {
        this.coverageStamps.fill(0)
        this.coverageRevision = 1
      }
      const stamps = this.coverageStamps,
        revision = this.coverageRevision
      for (let column = 0; column < columns; column++) {
        for (let row = 0; row < rows; row++) {
          const x = Math.min(Math.max(Math.floor((originI + column + row + 1) / 2), 0), map.size)
          const y = Math.min(Math.max(Math.floor((originJ + row - column + 1) / 2), 0), map.size)
          const key = x * (map.size + 1) + y
          if (stamps[key] === revision) continue
          stamps[key] = revision
          coordinates.push(x, y)
          const cell = map.grid[x]?.[y]
          references.push(cell)
          if (cell) cells.add(cell)
        }
      }
      cached = {
        grid: map.grid,
        size: map.size,
        originI,
        originJ,
        columns,
        rows,
        coordinates,
        references,
        cells,
      }
      this.coveredCells = cached
      return cells
    }
    const { coordinates } = cached
    // Materialization and editor operations can replace cells inside the same grid.
    let changed = cached.references.length !== coordinates.length / 2
    for (let index = 0; !changed && index < cached.references.length; index++) {
      changed = cached.references[index] !== map.grid[coordinates[index * 2]]?.[coordinates[index * 2 + 1]]
    }
    if (changed) {
      const cells = new Set<RuntimeCell>()
      cached.references.length = 0
      for (let index = 0; index < coordinates.length; index += 2) {
        const cell = map.grid[coordinates[index]]?.[coordinates[index + 1]]
        cached.references.push(cell)
        if (cell) cells.add(cell)
      }
      cached.cells = cells
    }
    return cached.cells
  }

  updateVisibleCells(): void {
    const { map, player } = this.context
    if (!map?.grid?.length) return
    const viewport = this.getViewportRect()
    map.updateRenderChunks?.(viewport)

    const startedAt = performance.now()
    try {
      if (!player?.views) return
      const newVisible = this.getCoveredCells(map, viewport)

      for (let cell of this.visibleCells) {
        if (!newVisible.has(cell)) {
          if (cell.has) cell.has.visible = false
          const corpses = cell.peekCorpses ? cell.peekCorpses() : cell.corpses
          if (corpses) for (const corpse of corpses) corpse.visible = false
        }
      }

      for (let cell of newVisible) {
        const corpses = cell.peekCorpses ? cell.peekCorpses() : cell.corpses
        const hasCameraCulledContent = cell.has || corpses?.size
        if (!this.visibleCells.has(cell) || hasCameraCulledContent) {
          cell.updateVisible()
        }
      }

      this.visibleCells = newVisible
    } finally {
      this.context.performance?.record('camera.visibleCells', performance.now() - startedAt)
    }
  }

  set(x: number, y: number, direct?: boolean): void {
    const {
      context: { map, app, menu },
    } = this
    const requestedCenter = direct ? { x: x + app.screen.width / 2, y: y + app.screen.height / 2 } : { x, y }
    const center = this.clampWorldPointToMap(requestedCenter.x, requestedCenter.y)
    this.camera = {
      x: center.x - app.screen.width / 2,
      y: center.y - app.screen.height / 2,
    }
    menu?.updateCameraMiniMap?.()
    map.setCoordinate(-this.camera.x, -this.camera.y)
    this.updateVisibleCells()
  }
}
