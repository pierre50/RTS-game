const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const babel = require('@babel/core')

function loadModule(relativePath, mocks) {
  const filename = path.join(__dirname, '..', relativePath)
  const source = fs.readFileSync(filename, 'utf8')
  const { code } = babel.transformSync(source, {
    filename,
    presets: [['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }], '@babel/preset-typescript'],
  })
  const module = { exports: {} }
  const localRequire = request => {
    if (Object.hasOwn(mocks, request)) return mocks[request]
    return require(request)
  }
  new Function('module', 'exports', 'require', code)(module, module.exports, localRequire)
  return module.exports
}

test('resource rally commands keep the spawned unit context', () => {
  const spawnCell = { i: 1, j: 1, category: 'Land', solid: false }
  const tree = { family: 'resource', category: 'Tree', type: 'Tree', isDestroyed: false }
  const rallyCell = { i: 2, j: 2, category: 'Land', solid: false, has: tree }
  const calls = []
  const unit = {
    sendToTree(target) {
      calls.push([this, target])
    },
    sendTo() {
      throw new Error('expected the resource-specific command')
    },
  }
  const building = {
    i: 0,
    j: 0,
    size: 1,
    rallyPoint: { i: 2, j: 2, direction: 0 },
    context: {
      map: {
        grid: [
          [null, null, null],
          [null, spawnCell, null],
          [null, null, rallyCell],
        ],
        randomItem: items => items[0],
      },
      menu: {},
    },
    owner: {
      population: 0,
      populationMax: 10,
      config: {
        units: {
          Villager: {},
        },
      },
      createUnit(options) {
        calls.push(['created', options])
        return unit
      },
      isPlayed: false,
    },
  }
  const { BuildingProduction } = loadModule('app/classes/building/BuildingProduction.ts', {
    'pixi.js': { Assets: {} },
    '../../constants': {
      ACTION_TYPES: {},
      FAMILY_TYPES: {
        animal: 'animal',
        building: 'building',
        resource: 'resource',
        unit: 'unit',
      },
      LABEL_TYPES: {},
      MENU_INFO_IDS: { populationText: 'populationText' },
      PLAYER_TYPES: {},
      POPULATION_MAX: 200,
    },
    '../../lib': {
      canAfford: () => true,
      changeSpriteColorDirectly: () => {},
      getActionCondition: () => false,
      getBuildingAsset: () => null,
      getFreeCellAroundPoint: () => spawnCell,
      getTexture: () => null,
      payCost: () => {},
      refundCost: () => {},
    },
    '../../lib/lang': {
      t: key => key,
    },
  })

  assert.equal(new BuildingProduction(building).placeUnit('Villager'), true)

  assert.equal(calls[0][0], 'created')
  assert.deepEqual(calls[0][1], { i: 1, j: 1, type: 'Villager' })
  assert.deepEqual(calls[1], [unit, tree])

  building.owner.population = 200
  building.owner.populationMax = 204
  assert.equal(new BuildingProduction(building).placeUnit('Villager'), false)
  assert.equal(calls.length, 2)
})

test('production does not charge or queue a villager at 200/204', () => {
  const spawnCell = { i: 1, j: 1, category: 'Land', solid: false }
  const calls = []
  const owner = {
    population: 200,
    populationMax: 204,
    food: 100,
    config: { units: { Villager: { cost: { food: 50 }, trainingTime: 0 } } },
    createUnit(options) {
      calls.push(['create', options])
      return { sendTo() {} }
    },
  }
  const building = {
    i: 0,
    j: 0,
    size: 1,
    owner,
    isBuilt: true,
    isDead: false,
    queue: [],
    loading: null,
    context: { map: { grid: [[spawnCell]], randomItem: items => items[0] }, menu: {} },
    startInterval(callback) {
      this.tick = callback
    },
    stopInterval() {},
  }
  const { BuildingProduction } = loadModule('app/classes/building/BuildingProduction.ts', {
    'pixi.js': { Assets: {} },
    '../../constants': { PLAYER_TYPES: { ai: 'ai' }, POPULATION_MAX: 200 },
    '../../lib': {
      canAfford: () => true,
      getFreeCellAroundPoint: () => spawnCell,
      payCost: (player, cost) => {
        player.food -= cost.food
      },
    },
    '../../lib/lang': { t: key => key },
  })
  const production = new BuildingProduction(building)
  building.placeUnit = type => production.placeUnit(type)

  assert.equal(production.buyUnit('Villager'), false)
  assert.equal(owner.food, 100)
  assert.deepEqual(building.queue, [])
  assert.equal(building.loading, null)
  assert.equal(building.tick, undefined)

  owner.population = 199
  assert.equal(production.buyUnit('Villager'), true)
  assert.equal(owner.food, 50)
  assert.deepEqual(building.queue, ['Villager'])
  for (let index = 0; index <= 100; index++) building.tick()
  assert.equal(owner.population, 200)
  assert.deepEqual(building.queue, [])
  assert.equal(calls.length, 1)
})

test('town center shows a villager button that queues and cancels production', () => {
  const calls = []
  const player = {
    config: { units: { Villager: { cost: { food: 50 }, icon: 'villager' } } },
    population: 1,
    populationMax: 10,
  }
  const menu = { context: { player } }
  const { BottombarManager } = loadModule('app/ui/BottombarManager.ts', {
    'pixi.js': { Assets: {} },
    '../constants': {
      FAMILY_TYPES: { building: 'building', unit: 'unit' },
      POPULATION_MAX: 200,
      SOUND_CUES: { ui: { menuClick: 'click' } },
    },
    '../lib': { canAfford: () => true, getIconPath: icon => icon, isValidCondition: () => true },
    '../lib/lang': { t: key => key },
    '../lib/buildings/walls': {},
    '../lib/buildings/towers': {},
    './BaseEntityInterface': {},
    './hudButton': {},
    '../lib/selectionActions': {},
    '../lib/uiSound': { playUiSound: () => {} },
  })
  const manager = new BottombarManager(menu)
  manager.toggleButtonCancel = () => {}
  const building = {
    family: 'building',
    queue: [],
    buyUnit: type => calls.push(['buy', type]),
    cancelUnits: type => calls.push(['cancel', type]),
  }
  const createElement = () => ({
    children: [],
    listeners: {},
    classList: { add() {} },
    appendChild(child) {
      this.children.push(child)
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener
    },
  })
  const oldDocument = global.document
  global.document = { createElement }
  try {
    const host = createElement()
    manager.getUnitButton('Villager').onCreate(building, host)
    assert.equal(host.children.length, 2)
    const [image, cancel] = host.children[0].children
    image.listeners.pointerup()
    cancel.listeners.pointerup()
    assert.deepEqual(calls, [
      ['buy', 'Villager'],
      ['cancel', 'Villager'],
    ])
  } finally {
    global.document = oldDocument
  }
})

test('villager button rejects both click paths at 200/204', () => {
  const calls = []
  const player = {
    config: { units: { Villager: { cost: { food: 50 }, icon: 'villager' } } },
    population: 200,
    populationMax: 204,
  }
  const menu = {
    context: { player },
    showMessage: (...args) => calls.push(['message', ...args]),
  }
  const { BottombarManager } = loadModule('app/ui/BottombarManager.ts', {
    'pixi.js': { Assets: {} },
    '../constants': {
      FAMILY_TYPES: { building: 'building' },
      POPULATION_MAX: 200,
      SOUND_CUES: { ui: { menuClick: 'click' } },
    },
    '../lib': { canAfford: () => true, getIconPath: icon => icon, isValidCondition: () => true },
    '../lib/lang': { t: key => key },
    '../lib/buildings/walls': {},
    '../lib/buildings/towers': {},
    './BaseEntityInterface': {},
    './hudButton': {},
    '../lib/selectionActions': {},
    '../lib/uiSound': { playUiSound: () => {} },
  })
  const manager = new BottombarManager(menu)
  manager.toggleButtonCancel = () => calls.push(['toggle'])
  const building = { family: 'building', queue: [], buyUnit: type => calls.push(['buy', type]) }
  const createElement = () => ({
    children: [],
    listeners: {},
    classList: { add() {} },
    appendChild(child) {
      this.children.push(child)
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener
    },
  })
  const oldDocument = global.document
  global.document = { createElement }
  try {
    const button = manager.getUnitButton('Villager')
    button.onClick(building)
    const host = createElement()
    button.onCreate(building, host)
    host.children[0].children[0].listeners.pointerup()
    assert.deepEqual(calls, [
      ['message', 'needHouses', 'warning'],
      ['message', 'needHouses', 'warning'],
    ])
  } finally {
    global.document = oldDocument
  }
})
