import { Assets } from 'pixi.js'
import { sound } from '@pixi/sound'

const MAX_CONCURRENT_LOADS = 4
const STARTUP_TIMEOUT_MS = 15_000

/** Audio is optional at startup: a stalled browser decoder must not hold the menu. */
export async function loadSounds(ids: string[], onProgress: (completed: number, total: number) => void): Promise<void> {
  let next = 0
  let completed = 0
  let loaded = 0
  let stopped = false
  const pending = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined

  onProgress(0, ids.length)
  console.info(`[Audio] Loading ${ids.length} sounds (${sound.useLegacy ? 'HTMLAudio' : 'WebAudio'})`)

  const worker = async () => {
    while (!stopped && next < ids.length) {
      const id = ids[next++]
      pending.add(id)
      try {
        await Assets.load(id)
        if (!stopped) loaded++
      } catch (error) {
        console.warn(`[Audio] Failed to load ${id}: ${String(error)}`)
      } finally {
        pending.delete(id)
      }
      if (!stopped) onProgress(++completed, ids.length)
    }
  }

  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_LOADS, ids.length) }, worker)),
      new Promise<void>(resolve => {
        timer = setTimeout(() => {
          stopped = true
          console.warn(
            `[Audio] Startup timeout; continuing with ${loaded}/${ids.length} sounds. Pending: ${[...pending].join(', ')}; not started: ${ids.length - next}`
          )
          resolve()
        }, STARTUP_TIMEOUT_MS)
      }),
    ])
  } finally {
    stopped = true
    clearTimeout(timer)
  }
  console.info(`[Audio] Ready: ${loaded}/${ids.length} sounds`)
}
