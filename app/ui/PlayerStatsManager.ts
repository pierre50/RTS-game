import type { Ticker } from 'pixi.js'
import { t } from '../lib/lang'
import { createHudButton } from './hudButton'
import { canPlayerStillAct, isPlayerEliminated } from '../lib'
import type Menu from '../classes/Menu'
import type { PlayerLike } from '../types/player'

type PlayerStatRow = {
  dead: boolean
  colorHex: string
  text: string
}

export class PlayerStatsManager {
  menu: Menu
  _open: boolean
  _renderEveryMs: number
  _renderCooldownMs: number
  _renderSignature: string | null
  _tickRender: (ticker: Ticker) => void
  btn: HTMLButtonElement
  el: HTMLDivElement

  constructor(menu: Menu) {
    this.menu = menu
    this._open = false
    this._renderEveryMs = 1000
    this._renderCooldownMs = 0
    this._renderSignature = null
    this._tickRender = ticker => this.update(ticker?.elapsedMS || 0)

    const section = document.createElement('div')
    section.className = 'hud-sidebar-section'
    this.btn = createHudButton('stats', t('playerStats'), () => this._toggle())
    this.btn.classList.add('player-stats-btn')
    this.btn.setAttribute('aria-expanded', 'false')
    this.btn.setAttribute('aria-controls', 'player-stats')
    section.appendChild(this.btn)

    this.el = document.createElement('div')
    this.el.id = 'player-stats'
    this.el.className = 'player-stats'
    this.el.hidden = true
    section.appendChild(this.el)
    menu.sidebar.appendChild(section)
  }

  _toggle(): void {
    this._open = !this._open
    this.btn.setAttribute('aria-expanded', String(this._open))
    this.btn.classList.toggle('is-active', this._open)
    this.el.hidden = !this._open
    if (this._open) {
      this.menu.context.app.ticker.add(this._tickRender)
      this._render()
      this.el.classList.add('player-stats--open')
    } else {
      this.menu.context.app.ticker.remove(this._tickRender)
      this.el.classList.remove('player-stats--open')
    }
  }

  _getRenderData(): PlayerStatRow[] {
    const { players = [], player: me } = this.menu.context
    const sorted = [...players].sort((a: PlayerLike, b: PlayerLike) => {
      const activeDiff = Number(canPlayerStillAct(b)) - Number(canPlayerStillAct(a))
      if (activeDiff !== 0) return activeDiff

      const scoreA = a.units.length + a.buildings.length
      const scoreB = b.units.length + b.buildings.length
      return scoreB - scoreA
    })
    return sorted.map((p: PlayerLike, rank: number) => {
      const dead = isPlayerEliminated(p)
      const isMe = p === me
      const label = isMe ? t('you') : (p.color?.charAt(0).toUpperCase() ?? '') + p.color?.slice(1)
      return {
        dead,
        colorHex: p.colorHex,
        text: `${rank + 1}. ${label}: ${p.units.length}/${p.buildings.length}`,
      }
    })
  }

  _getSignature(rows: PlayerStatRow[]): string {
    return rows.map(({ dead, colorHex, text }) => `${dead ? 1 : 0}|${colorHex}|${text}`).join('\n')
  }

  _render(): void {
    const rows = this._getRenderData()
    const nextSignature = this._getSignature(rows)

    if (nextSignature === this._renderSignature) {
      return
    }

    this._renderSignature = nextSignature
    this.el.innerHTML = ''

    rows.forEach(({ dead, colorHex, text }) => {
      const span = document.createElement('span')
      span.className = 'player-stats-name' + (dead ? ' player-stats-name--dead' : '')
      span.style.color = colorHex
      span.textContent = text

      this.el.appendChild(span)
    })
  }

  update(elapsedMs: number = 0): void {
    if (!this._open) return

    this._renderCooldownMs -= elapsedMs
    if (this._renderCooldownMs > 0) return

    this._renderCooldownMs = this._renderEveryMs
    this._render()
  }

  destroy(): void {
    this.menu.context.app.ticker.remove(this._tickRender)
    this.btn.remove()
    this.el.remove()
  }
}
