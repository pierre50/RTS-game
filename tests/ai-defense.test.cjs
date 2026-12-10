const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const babel = require('@babel/core')

function loadAIPlayer() {
  const filename = path.join(__dirname, '../app/classes/players/AIPlayer.ts')
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    presets: [
      ['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }],
      ['@babel/preset-typescript', { allowDeclareFields: true }],
    ],
  })
  const mocks = {
    './Player': { Player: class {} },
    '../../lib': {},
    '../../constants': {
      ACTION_TYPES: { attack: 'attack' },
      BUILDING_TYPES: {},
      FAMILY_TYPES: { animal: 'animal', building: 'building', unit: 'unit' },
      PLAYER_TYPES: {},
      RESOURCE_TYPES: {},
      UNIT_TYPES: { villager: 'Villager' },
    },
    '../../ai/AIStrategy': { AIStrategy: class {} },
    '../../ai/AIEconomy': { AIEconomy: class {} },
    '../../ai/unitGroups': {},
  }
  const module = { exports: {} }
  new Function('module', 'exports', 'require', code)(module, module.exports, request => {
    if (Object.hasOwn(mocks, request)) return mocks[request]
    if (/\/(frameCache|SpatialIndex|Traversal|RevisionSet)$/.test(request))
      return require('./helpers/load-ts.cjs')(path.resolve(path.dirname(filename), request + '.ts'))
    return require(request)
  })
  return module.exports.AI
}

test('a remote skirmish does not pull distant idle soldiers into defense', () => {
  const AI = loadAIPlayer()
  const ai = Object.create(AI.prototype)
  const target = { label: 'worker', i: 0, j: 0, type: 'Villager', family: 'unit' }
  const hostile = { label: 'raider', i: 1, j: 1, type: 'Soldier', family: 'unit' }
  const orders = []
  const nearby = { label: 'nearby', i: 4, j: 0, sendTo: enemy => orders.push(['nearby', enemy.label]) }
  const distant = { label: 'distant', i: 80, j: 80, sendTo: enemy => orders.push(['distant', enemy.label]) }
  const profile = {
    hostileAnimals: [],
    hostileMilitary: [hostile],
    hostileVillagers: [],
    isCriticalBuilding: false,
    isDirectVillageAssault: false,
    isNearHome: false,
    isRemoteVillagerIncident: true,
    shouldRecallAssaultUnits: false,
  }
  ai.getActiveThreats = () => [{ target, hostiles: [hostile], profile }]
  ai.getDefensePowerNeed = () => 1
  ai.strategy = { military: { getCombatPower: () => 1 } }

  assert.equal(ai.handleThreatResponses({ villagers: [], waitingMilitary: [distant, nearby], assaultMilitary: [] }), 1)
  assert.deepEqual(orders, [['nearby', 'raider']])
})
