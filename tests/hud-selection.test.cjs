const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const load = require('./helpers/load-ts.cjs')
const constants = { FAMILY_TYPES: { unit: 'unit', building: 'building' } }
const { canDeleteEntity, deletePlayerSelection } = load(path.join(__dirname, '../app/lib/selectionActions.ts'), {
  '../constants': constants,
})

function createPlayer() {
  return {
    selectedUnits: [],
    selectedUnit: null,
    selectedBuilding: null,
    unselectAll() {
      this.selectedUnits.length = 0
      this.selectedUnit = null
      this.selectedBuilding = null
    },
  }
}

test('deleting a group takes a snapshot, deletes owned units once, and excludes foreign or dead entities', () => {
  const player = createPlayer()
  const removed = []
  const unit = (id, owner = player, extra = {}) => ({
    family: 'unit',
    owner,
    ...extra,
    die() {
      removed.push(id)
    },
  })
  const first = unit('first')
  player.selectedUnits = [first, unit('second'), unit('enemy', {}), unit('dead', player, { isDead: true })]
  player.selectedUnit = first
  deletePlayerSelection(player)
  assert.deepEqual(removed, ['first', 'second'])
  assert.deepEqual(player.selectedUnits, [])
  assert.equal(player.selectedUnit, null)
})

test('owned buildings including construction sites can be deleted; foreign buildings and resources cannot', () => {
  const player = createPlayer()
  let deleted = 0
  const building = {
    family: 'building',
    owner: player,
    isBuilt: false,
    die() {
      deleted++
    },
  }
  player.selectedBuilding = building
  assert.equal(canDeleteEntity(building, player), true)
  deletePlayerSelection(player)
  assert.equal(deleted, 1)
  assert.equal(player.selectedBuilding, null)

  const foreign = { ...building, owner: {} }
  player.selectedBuilding = foreign
  deletePlayerSelection(player)
  assert.equal(deleted, 1)
  assert.equal(player.selectedBuilding, foreign)
  assert.equal(canDeleteEntity({ ...building, family: 'resource' }, player), false)
  assert.equal(canDeleteEntity({ ...building, isDestroyed: true }, player), false)
  assert.equal(canDeleteEntity(null, player), false)
})

test('minimap clicks map to the same world location after moving and resizing the minimap', () => {
  const { MinimapInputController } = load(path.join(__dirname, '../app/ui/MinimapInputController.ts'), {
    '../lib': {},
    '../constants': {},
  })
  let rect = { left: 8, top: 56, width: 242, height: 122 }
  const controller = new MinimapInputController({
    bottombarMap: { getBoundingClientRect: () => rect },
    cameraMinimap: { width: 300, height: 150 },
    minimapManager: { getMinimapParams: () => ({ factor: 20, translate: 75 }) },
  })
  const point = () =>
    controller.getMinimapPointer({
      clientX: rect.left + rect.width * 0.75,
      clientY: rect.top + rect.height * 0.5,
    })
  assert.deepEqual(point(), { x: 1500, y: 1500 })
  rect = { left: 40, top: 100, width: 180, height: 90 }
  assert.deepEqual(point(), { x: 1500, y: 1500 })
})
