import { playClickSound } from '../lib/uiSound'
import { createUiIcon, type UiIcon } from './icons'

export function createHudButton(icon: UiIcon, label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'hud-icon-btn ui-btn'
  button.title = label
  button.setAttribute('aria-label', label)
  button.appendChild(createUiIcon(icon))
  button.addEventListener('click', event => {
    event.stopPropagation()
    playClickSound()
    action()
  })
  return button
}
