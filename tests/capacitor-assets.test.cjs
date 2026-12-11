const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')

function configure(baseUrl, fetch) {
  let adapter = { getBaseUrl: () => baseUrl, fetch }
  const { configureCapacitorAssets } = load(path.join(__dirname, '../app/lib/capacitorAssets.ts'), {
    'pixi.js': {
      DOMAdapter: {
        get: () => adapter,
        set: value => {
          adapter = value
        },
      },
    },
  })
  configureCapacitorAssets()
  return adapter
}

const localResponse = (data = new Uint8Array([82, 73, 70, 70]), overrides = {}) => ({
  status: 0,
  type: 'basic',
  headers: new Headers({ 'Content-Type': 'audio/wav' }),
  arrayBuffer: async () => data.buffer,
  ...overrides,
})

test('Capacitor WAV responses with status zero become readable successful responses for Pixi Sound', async () => {
  const adapter = configure('capacitor://localhost/index.html', async () => localResponse())
  const response = await adapter.fetch('assets/sounds/button.wav')
  assert.equal(response.ok, true)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Content-Type'), 'audio/wav')
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([82, 73, 70, 70]))
})

test('normal web and Electron fetching remain unchanged', () => {
  const fetch = async () => localResponse()
  for (const url of ['https://example.com/', 'http://localhost:8080/', 'file:///game/build/index.html']) {
    assert.equal(configure(url, fetch).fetch, fetch)
  }
})

test('external URLs, non-audio assets, empty bodies, opaque responses and HTTP errors are not normalized', async () => {
  const cases = [
    ['https://example.com/assets/sounds/button.wav', localResponse()],
    ['capacitor://other/assets/sounds/button.wav', localResponse()],
    ['assets/data/config.json', localResponse()],
    ['assets/sounds/button.wav', localResponse(new Uint8Array())],
    ['assets/sounds/button.wav', localResponse(undefined, { type: 'opaque' })],
    ['assets/sounds/button.wav', localResponse(undefined, { type: 'opaqueredirect' })],
    ['assets/sounds/button.wav', new Response('missing', { status: 404 })],
    ['assets/sounds/button.wav', new Response('ok', { status: 200 })],
  ]
  for (const [url, original] of cases) {
    const adapter = configure('capacitor://localhost/', async () => original)
    assert.equal(await adapter.fetch(url), original)
  }
})

test('fetch errors propagate and request options are preserved', async () => {
  const error = new Error('Missing local asset')
  const options = { signal: new AbortController().signal }
  const adapter = configure('capacitor://localhost/', async (url, receivedOptions) => {
    assert.equal(url, 'assets/sounds/missing.wav')
    assert.equal(receivedOptions, options)
    throw error
  })
  await assert.rejects(adapter.fetch('assets/sounds/missing.wav', options), error)
})
