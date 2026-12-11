import { Modal } from '../lib'
import { playClickSound } from '../lib/uiSound'
import { t } from '../lib/lang'
import { listSaves, loadSave, deleteSave } from '../serialization/SaveStorage'
import type { SaveIndexEntry, SaveRecord } from '../types/save'

export function openSaveListModal({
  onLoad,
  onError,
  onClose,
}: {
  onLoad: (saveData: SaveRecord) => void
  onError?: (message: string) => void
  onClose?: () => void
}): void {
  let saves: SaveIndexEntry[] = listSaves()

  const wrapper = document.createElement('div')
  wrapper.className = 'save-list-wrapper'

  const listEl = document.createElement('div')
  listEl.className = 'save-list'

  let modal: Modal
  const errorStatus = document.createElement('span')
  errorStatus.className = 'save-list-error'
  errorStatus.setAttribute('role', 'status')
  errorStatus.setAttribute('aria-live', 'polite')

  function reportError(message: string): void {
    errorStatus.textContent = message
    onError?.(message)
  }

  function confirmDeleteSave(key: string, name: string): void {
    const content = document.createElement('div')
    content.className = 'modal-menu'

    const message = document.createElement('p')
    message.className = 'save-list-confirm-message'
    message.textContent = t('confirmDeleteSave', { name })
    content.appendChild(message)

    const confirmBtn = document.createElement('button')
    confirmBtn.type = 'button'
    confirmBtn.className = 'ui-btn'
    confirmBtn.textContent = t('deleteSave')

    const cancelBtn = document.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'ui-btn'
    cancelBtn.textContent = t('cancel')

    const confirmModal = new Modal({
      title: t('deleteSave'),
      content,
    })

    confirmBtn.addEventListener('click', playClickSound)
    confirmBtn.addEventListener('click', () => {
      confirmModal.close()
      deleteSave(key)
      saves = saves.filter(save => save.key !== key)
      renderList()
    })
    cancelBtn.addEventListener('click', playClickSound)
    cancelBtn.addEventListener('click', () => confirmModal.close())

    content.appendChild(confirmBtn)
    content.appendChild(cancelBtn)
  }

  function renderList(): void {
    listEl.innerHTML = ''
    if (saves.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'save-list-empty'
      empty.textContent = t('noSaves')
      listEl.appendChild(empty)
    } else {
      saves.forEach(({ key, name }) => {
        const row = document.createElement('div')
        row.className = 'save-list-row'

        const nameEl = document.createElement('span')
        nameEl.className = 'save-list-name'
        nameEl.textContent = name

        const loadBtn = document.createElement('button')
        loadBtn.className = 'ui-btn'
        loadBtn.textContent = t('load')
        loadBtn.addEventListener('click', playClickSound)
        loadBtn.addEventListener('click', () => {
          try {
            const saveData = loadSave(key)
            modal.close()
            onLoad(saveData)
          } catch {
            reportError(t('corruptSave'))
          }
        })

        const deleteBtn = document.createElement('button')
        deleteBtn.className = 'ui-btn'
        deleteBtn.textContent = t('delete')
        deleteBtn.title = t('deleteSave')
        deleteBtn.setAttribute('aria-label', `${t('deleteSave')} : ${name}`)
        deleteBtn.addEventListener('click', playClickSound)
        deleteBtn.addEventListener('click', () => confirmDeleteSave(key, name))

        row.appendChild(nameEl)
        row.appendChild(loadBtn)
        row.appendChild(deleteBtn)
        listEl.appendChild(row)
      })
    }
  }

  renderList()
  wrapper.appendChild(listEl)

  wrapper.appendChild(errorStatus)

  modal = new Modal({ title: t('loadGame'), content: wrapper, onClose })
}
