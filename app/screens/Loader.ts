import { Assets, Container } from 'pixi.js'
import { t } from '../lib/lang'
import { ASSET_BUNDLES, ASSET_LOAD_SEQUENCE } from '../config/assetManifest'
import { loadSounds } from '../lib/loadSounds'

/**
 * Loading Screen
 *
 * @exports LoaderScreen
 */

export default class LoaderScreen extends Container {
  loadingDiv: HTMLDivElement
  done: () => void

  constructor() {
    super()

    this.loadingDiv = document.createElement('div')
    this.loadingDiv.className = 'loading'
    document.body.prepend(this.loadingDiv)
    this.done = () => {}
  }

  async start(): Promise<void> {
    Object.entries(ASSET_BUNDLES).forEach(([bundleName, assets]) => {
      // Atlases reuse frame names (000.png, etc.). Namespace their global
      // cache entries while preserving each sheet's local texture names.
      Assets.addBundle(
        bundleName,
        Object.fromEntries(
          Object.entries(assets).map(([id, src]) => [
            id,
            src.endsWith('/texture.json') ? { src, data: { cachePrefix: `${id}/` } } : src,
          ])
        )
      )
    })

    for (const { bundle, messageKey } of ASSET_LOAD_SEQUENCE) {
      const onProgress = (progress: number) => {
        const percent = Math.max(0, Math.min(100, Math.round(progress * 100)))
        this.loadingDiv.textContent = `${t(messageKey)} ${percent}%`
      }
      onProgress(0)
      if (bundle === 'sounds') {
        await loadSounds(Object.keys(ASSET_BUNDLES.sounds), (completed, total) => {
          onProgress(total > 0 ? completed / total : 1)
        })
      } else {
        await Assets.loadBundle(bundle, onProgress)
      }
    }

    Assets.cache.set('config', {
      buildings: Assets.cache.get('buildingsData'),
      units: Assets.cache.get('unitsData'),
      resources: Assets.cache.get('resourcesData'),
      animals: Assets.cache.get('animalsData'),
      projectiles: Assets.cache.get('projectilesData'),
      cells: Assets.cache.get('cellsData'),
    })

    this.loadingDiv.remove()
  }
}
