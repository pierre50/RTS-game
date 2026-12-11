const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { Cache, Texture, TextureSource, spritesheetAsset } = require('pixi.js')
const load = require('./helpers/load-ts.cjs')

test('startup namespaces every atlas and Pixi caches overlapping frames without collisions', async t => {
  const bundles = {}
  const { default: Loader } = load(path.join(__dirname, '../app/screens/Loader.ts'), {
    'pixi.js': {
      Container: class {},
      Assets: {
        addBundle: (name, assets) => {
          bundles[name] = assets
        },
        loadBundle: async () => {},
        cache: { get() {}, set() {} },
      },
    },
    '../lib/lang': { t: key => key },
    '../lib/loadSounds': { loadSounds: async () => {} },
  })
  const loader = Object.create(Loader.prototype)
  loader.loadingDiv = { remove() {} }
  await loader.start()

  const globalKeys = new Set()
  let atlasCount = 0
  for (const assets of Object.values(bundles)) {
    for (const [id, entry] of Object.entries(assets)) {
      const src = typeof entry === 'string' ? entry : entry.src
      if (!src.endsWith('/texture.json')) {
        assert.equal(typeof entry, 'string', 'config and sound loading stays unchanged')
        continue
      }
      atlasCount++
      const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../public', src), 'utf8'))
      for (const frame of Object.keys(data.frames)) {
        const key = `${entry.data?.cachePrefix ?? ''}${frame}`
        assert.equal(globalKeys.has(key), false, `duplicate global frame: ${id}: ${key}`)
        globalKeys.add(key)
      }
    }
  }
  assert.ok(atlasCount > 100, 'covers the full startup atlas manifest')

  const warnings = t.mock.method(console, 'warn', () => {})
  const sheets = []
  Cache.reset()
  t.after(() => {
    Cache.reset()
    for (const sheet of sheets) sheet.destroy(true)
  })
  for (const id of ['terrain/desert', 'terrain/grass']) {
    const entry = bundles.terrain[id]
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../public', entry.src), 'utf8'))
    const texture = new Texture({ source: new TextureSource({ width: data.meta.size.w, height: data.meta.size.h }) })
    const sheet = await spritesheetAsset.loader.parse(data, {
      src: entry.src,
      data: { ...entry.data, texture },
    })
    sheets.push(sheet)
    Cache.set(id, sheet)
    assert.equal(Cache.get(id), sheet)
    assert.equal(Cache.get(`${id}/000.png`), sheet.textures['000.png'])
  }
  assert.equal(Cache.has('000.png'), false)
  assert.notEqual(sheets[0].textures['000.png'], sheets[1].textures['000.png'])
  Cache.remove('terrain/desert')
  assert.equal(Cache.get('terrain/grass/000.png'), sheets[1].textures['000.png'])
  assert.equal(warnings.mock.callCount(), 0)
})
