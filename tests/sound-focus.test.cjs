const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')

const app = file => path.join(__dirname, '../app', file)

test('game and UI sounds discard background cues and only play new cues after focus returns', t => {
  let focused = true
  const document = { visibilityState: 'visible', hasFocus: () => focused }
  const previousDocument = global.document
  const previousAudio = global.Audio
  global.document = document
  const gameCalls = []
  const uiCalls = []
  global.Audio = class {
    constructor(url) {
      this.url = url
    }
    play() {
      uiCalls.push(this.url)
      return Promise.resolve()
    }
  }
  t.after(() => {
    global.document = previousDocument
    global.Audio = previousAudio
  })
  const { playSoundCue } = load(app('lib/sound.ts'), {
    '@pixi/sound': {
      sound: { play: cue => gameCalls.push(cue), exists: () => true, find: () => ({ isLoaded: true }) },
    },
  })
  const { playUiSound } = load(app('lib/uiSound.ts'), {
    './settings': { getVolume: () => 0.6 },
    '../constants': {},
  })

  assert.equal(playSoundCue('before'), 'before')
  playUiSound('before')
  focused = false // A visible window can still lose focus.
  for (let index = 0; index < 20; index++) {
    assert.equal(playSoundCue('background'), null)
    playUiSound('background')
  }
  focused = true
  document.visibilityState = 'hidden'
  assert.equal(playSoundCue('hidden'), null)
  playUiSound('hidden')
  document.visibilityState = 'visible'
  assert.equal(playSoundCue('after'), 'after')
  playUiSound('after')
  assert.deepEqual(gameCalls, ['before', 'after'])
  assert.deepEqual(uiCalls, ['assets/sounds/before.wav', 'assets/sounds/after.wav'])
})

test('losing window focus stops current game and UI sounds, with listener cleanup on exit', t => {
  const previousWindow = global.window
  const previousDocument = global.document
  global.window = new EventTarget()
  global.document = new EventTarget()
  t.after(() => {
    global.window = previousWindow
    global.document = previousDocument
  })
  let gameStops = 0
  let uiStops = 0
  const { default: Game } = load(app('screens/Game.ts'), {
    'pixi.js': { Container: class {} },
    '@pixi/sound': { sound: { stopAll: () => gameStops++ } },
    '../lib/lang': {},
    '../classes/map': {},
    '../classes/Menu': {},
    '../classes/Controls': {},
    '../lib': { debounce: callback => callback },
    '../lib/ActionScheduler': {},
    '../lib/uiSound': { stopAllUiSounds: () => uiStops++ },
    '../serialization/SaveValidator': {},
    '../serialization/SaveStorage': {},
    '../serialization/SaveSerializer': {},
    '../serialization/MapBlueprintLoader': {},
    '../dev-console/DevConsole': {},
    '../dev-console/actions/shared': {},
    '../services/PerformanceMonitor': {},
    '../lib/settings': {},
    '../ui/GameLoadingScreen': {},
    '../services/AmbientBirds': {},
    '../constants': {},
  })
  const game = Object.create(Game.prototype)
  game._attachWindowListeners()
  window.dispatchEvent(new Event('blur'))
  assert.equal(gameStops, 1)
  assert.equal(uiStops, 1)
  game._removeWindowListeners()
  window.dispatchEvent(new Event('blur'))
  assert.equal(gameStops, 1)
  assert.equal(uiStops, 1)
})
