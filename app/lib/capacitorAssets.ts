import { DOMAdapter } from 'pixi.js'

/** Capacitor's iOS media handler uses URLResponse, which has no HTTP status. */
export function configureCapacitorAssets(): void {
  const adapter = DOMAdapter.get()
  const baseUrl = new URL(adapter.getBaseUrl())
  if (baseUrl.protocol !== 'capacitor:') return

  DOMAdapter.set({
    ...adapter,
    async fetch(input, options) {
      const response = await adapter.fetch(input, options)
      const url = new URL(typeof input === 'string' ? input : input.url, baseUrl)
      const isBundledSound =
        url.protocol === baseUrl.protocol &&
        url.host === baseUrl.host &&
        url.pathname.startsWith('/assets/sounds/') &&
        url.pathname.endsWith('.wav')

      // Only normalize readable local media. HTTP failures and opaque responses
      // must still fail through the normal Pixi loader.
      if (isBundledSound && response.status === 0 && response.type !== 'opaque' && response.type !== 'opaqueredirect') {
        const data = await response.arrayBuffer()
        if (data.byteLength > 0) return new Response(data, { status: 200, headers: response.headers })
      }
      return response
    },
  })
}
