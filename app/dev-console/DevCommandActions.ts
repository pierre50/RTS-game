export {
  aiInfo,
  performanceReport,
  toggleCoordsDebug,
  toggleGridDebug,
  togglePathDebug,
  togglePerfDebug,
  toggleSolidDebug,
  toggleVisionDebug,
} from './actions/debug'

export {
  toggleFog,
  toggleResourcesVisibility,
  toggleTerrainReveal,
  highlightInstances,
  killResources,
} from './actions/map'

export {
  addResources,
  applyAllTechnologies,
  applyTechnology,
  healAll,
  killEntities,
  setAge,
  setCiv,
  setGameSpeed,
  setPopMax,
  toggleInstantMode,
} from './actions/player'

export { spawnAnimals, spawnBuilding, spawnUnits } from './actions/spawn'
