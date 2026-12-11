import { MinimapManager } from '../ui/MinimapManager'
import { BottombarManager } from '../ui/BottombarManager'
import { PlayerStatsManager } from '../ui/PlayerStatsManager'
import { TopbarView } from '../ui/TopbarView'
import { PauseMenu } from '../ui/PauseMenu'
import { MinimapInputController } from '../ui/MinimapInputController'
import { MenuTooltip } from '../ui/MenuTooltip'
import { createHudButton } from '../ui/hudButton'
import { t } from '../lib/lang'
import type { GameContextLike, MenuLike } from '../types/context'
import type { ResourceEntity, RuntimeEntity } from '../types/entities'
import type { PlayerLike } from '../types/player'
import type { MinimapPlayerCanvas, MenuButtonSpec } from '../types/ui'
import type { ResourceAmount } from '../types/common'

export default class Menu implements MenuLike {
  context: GameContextLike
  gameHud: HTMLDivElement
  bottombar: HTMLDivElement
  bottombarInfo: HTMLDivElement
  bottombarMenu: HTMLDivElement
  bottombarMap: HTMLDivElement
  terrainMinimap: HTMLCanvasElement
  playersMinimap: MinimapPlayerCanvas[]
  resourcesMinimap: HTMLCanvasElement
  cameraMinimap: HTMLCanvasElement
  minimapManager: MinimapManager
  bottombarManager: BottombarManager
  playerStatsManager: PlayerStatsManager
  pauseMenu: PauseMenu
  topbarView: TopbarView
  minimapInputController: MinimapInputController
  menuTooltip: MenuTooltip
  sidebar: HTMLDivElement
  selectionActions: HTMLDivElement
  placementCancel: HTMLButtonElement
  icons!: Record<string, string>
  infoIcons!: Record<string, string>
  topbar!: HTMLDivElement
  resources!: HTMLDivElement
  updatePlayerMiniMap: (owner: PlayerLike) => void
  updateResourcesMiniMap: () => void
  updateCameraMiniMap: () => void
  _infoCache: Map<string, HTMLElement> | null
  selection: RuntimeEntity | null

  constructor(context: GameContextLike) {
    this.context = context
    this.gameHud = document.createElement('div')
    this.gameHud.className = 'game-hud game-play-hud'
    this.sidebar = document.createElement('div')
    this.sidebar.className = 'hud-sidebar'
    this.selectionActions = document.createElement('div')
    this.selectionActions.className = 'selection-actions'
    this.gameHud.appendChild(this.sidebar)
    this.bottombar = document.createElement('div')
    this.bottombar.className = 'bottombar bar'
    this.bottombar.hidden = true
    this.bottombarInfo = document.createElement('div')
    this.bottombarInfo.className = 'bottombar-info'
    this.bottombarMenu = document.createElement('div')
    this.bottombarMenu.className = 'bottombar-menu'
    const bottombarMapWrap = document.createElement('div')
    bottombarMapWrap.className = 'bottombar-map-wrap'
    this.bottombarMap = document.createElement('div')
    this.bottombarMap.className = 'bottombar-map'
    bottombarMapWrap.appendChild(this.bottombarMap)

    this.terrainMinimap = document.createElement('canvas')
    this.playersMinimap = []
    this.resourcesMinimap = document.createElement('canvas')
    this.cameraMinimap = document.createElement('canvas')
    this.cameraMinimap.classList.add('minimap-camera')

    this.bottombarMap.appendChild(this.terrainMinimap)
    this.bottombarMap.appendChild(this.resourcesMinimap)
    this.bottombarMap.appendChild(this.cameraMinimap)
    this.bottombar.appendChild(this.bottombarInfo)
    this.bottombar.appendChild(this.bottombarMenu)
    const minimapSection = document.createElement('div')
    minimapSection.className = 'hud-sidebar-section'
    bottombarMapWrap.id = 'hud-minimap'
    const minimapButton = createHudButton('map', t('minimap'), () => {
      bottombarMapWrap.hidden = !bottombarMapWrap.hidden
      minimapButton.setAttribute('aria-expanded', String(!bottombarMapWrap.hidden))
      minimapButton.classList.toggle('is-active', !bottombarMapWrap.hidden)
      this.minimapInputController.onPointerCancel()
      if (!bottombarMapWrap.hidden) this.updateCameraMiniMapEvt()
    })
    minimapButton.classList.add('minimap-btn', 'is-active')
    minimapButton.setAttribute('aria-expanded', 'true')
    minimapButton.setAttribute('aria-controls', bottombarMapWrap.id)
    minimapSection.appendChild(minimapButton)
    minimapSection.appendChild(bottombarMapWrap)
    this.sidebar.appendChild(minimapSection)
    this.bottombar.appendChild(this.selectionActions)
    this.gameHud.appendChild(this.bottombar)
    this.placementCancel = createHudButton('close', t('cancel'), () => {
      if (this.context.controls.isInteractionBlocked()) return
      this.context.controls.removeMouseBuilding()
    })
    this.placementCancel.classList.add('placement-cancel')
    this.placementCancel.hidden = true
    this.gameHud.appendChild(this.placementCancel)
    document.body.appendChild(this.gameHud)

    this.minimapManager = new MinimapManager(this)
    this.bottombarManager = new BottombarManager(this)
    this.playerStatsManager = new PlayerStatsManager(this)
    this.pauseMenu = new PauseMenu(this)
    this.topbarView = new TopbarView(this)
    this.minimapInputController = new MinimapInputController(this)
    this.menuTooltip = new MenuTooltip()

    this.topbarView.build()
    this.minimapInputController.bind()

    // Expose throttled minimap updaters as top-level properties for external callers
    this.updatePlayerMiniMap = this.minimapManager.updatePlayerMiniMap
    this.updateResourcesMiniMap = this.minimapManager.updateResourcesMiniMap
    this.updateCameraMiniMap = this.minimapManager.updateCameraMiniMap

    this._infoCache = null
    this.selection = null
    this.updateTopbar()
  }

  destroy(): void {
    this.menuTooltip.destroy()
    this.minimapInputController.destroy()
    this.playerStatsManager.destroy()
    this.gameHud.remove()
    this.topbarView.destroy()
  }

  init(): void {
    this.minimapManager.initMiniMap()
    this.updateTopbar()
    this.bottombarManager.preloadIcons(this.context.player)
  }

  updateTopbar(): void {
    this.topbarView.update()
  }

  setBuildingPlacement(active: boolean): void {
    this.gameHud.classList.toggle('is-placing-building', active)
    this.placementCancel.hidden = !active
    if (active) {
      this.menuTooltip.clearLongPress()
      this.menuTooltip.hide()
      this.minimapInputController.onPointerCancel()
    }
  }

  updateAgeTheme(age = 0): void {
    this.topbarView.updateAgeTheme(age)
  }

  showMessage(message: string, type = 'error'): void {
    const {
      context: { gamebox },
    } = this
    if (document.getElementById('msg')) {
      document.getElementById('msg')?.remove()
    }
    const box = document.createElement('div')
    box.id = 'msg'
    box.className = 'message'
    const msg = document.createElement('span')
    msg.textContent = message
    msg.className = `message-content message-content--${type}`

    box.appendChild(msg)
    gamebox.appendChild(box)
    setTimeout(() => {
      box.remove()
    }, 3000)
  }

  // Minimap delegates
  getMinimapFactor(): number {
    return this.minimapManager.getMinimapFactor()
  }
  revealTerrainMinimap(): void {
    return this.minimapManager.revealTerrainMinimap()
  }
  rebuildTerrainMiniMapFromViews(): void {
    return this.minimapManager.rebuildTerrainMiniMapFromViews()
  }
  updateTerrainMiniMap(i: number, j: number): void {
    return this.minimapManager.updateTerrainMiniMap(i, j)
  }
  updateResourceMiniMap(resource: ResourceEntity): void {
    return this.minimapManager.updateResourceMiniMap(resource)
  }
  updatePlayerMiniMapEvt(owner: PlayerLike): void {
    return this.minimapManager.updatePlayerMiniMapEvt(owner)
  }
  updateResourcesMiniMapEvt(): void {
    return this.minimapManager.updateResourcesMiniMapEvt()
  }
  updateCameraMiniMapEvt(): void {
    return this.minimapManager.updateCameraMiniMapEvt()
  }

  // PlayerStats delegate
  updatePlayerStats(): void {
    return this.playerStatsManager.update()
  }

  // Bottombar delegates
  resetInfo(): void {
    return this.bottombarManager.resetInfo()
  }
  generateInfo(selection: RuntimeEntity): void {
    return this.bottombarManager.generateInfo(selection)
  }
  updateInfo(target: string, action: string | number | ((element: HTMLElement) => void)): void {
    this.bottombarManager.updateInfo(target, action)
  }
  updateButtonContent(target: string, action: string | ((element: HTMLElement) => void)): void {
    this.bottombarManager.updateButtonContent(target, action)
  }
  toggleButtonCancel(target: string, value: boolean): void {
    return this.bottombarManager.toggleButtonCancel(target, value)
  }
  updateBottombar(): void {
    return this.bottombarManager.updateBottombar()
  }
  setBottombar(selection?: RuntimeEntity | null): void {
    return this.bottombarManager.setBottombar(selection)
  }
  getMessage(cost: ResourceAmount): string {
    return this.bottombarManager.getMessage(cost)
  }
  getUnitButton(type: string): MenuButtonSpec {
    return this.bottombarManager.getUnitButton(type)
  }
  getRallyPointButton(): MenuButtonSpec {
    return this.bottombarManager.getRallyPointButton()
  }
  getBuildingButton(type: string, ownerOverride: PlayerLike | null = null): MenuButtonSpec {
    return this.bottombarManager.getBuildingButton(type, ownerOverride)
  }
  getTechnologyButton(type: string): MenuButtonSpec {
    return this.bottombarManager.getTechnologyButton(type)
  }
  handleHotkey(key: string): void {
    if (this.context.controls.mouseBuilding) return
    return this.bottombarManager.handleHotkey(key)
  }
}
