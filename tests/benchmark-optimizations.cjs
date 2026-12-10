// Deterministic micro-benchmarks, separate from the correctness tests.
// Run with: node tests/benchmark-optimizations.cjs
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const load = require('./helpers/load-ts.cjs')
const app = file => path.join(__dirname, '../app', file)
const maths = load(app('lib/maths.ts'), { '../constants': {} })
const baseline = load(path.join(__dirname, 'fixtures/pathfinding-reference.ts'), {
  '../lib/maths': maths,
}).findInstancePath
const optimized = load(app('services/Pathfinding.ts'), { '../lib/maths': maths }).findInstancePath

function medianMilliseconds(operation, repetitions) {
  for (let warmup = 0; warmup < 20; warmup++) operation()
  const samples = []
  for (let sample = 0; sample < 5; sample++) {
    const start = performance.now()
    for (let repeat = 0; repeat < repetitions; repeat++) operation()
    samples.push((performance.now() - start) / repetitions)
  }
  return samples.sort((a, b) => a - b)[2]
}

const results = []
for (const blocked of [false, true]) {
  const measure = findPath => {
    const grid = Array.from({ length: 128 }, (_, i) => Array.from({ length: 128 }, (_, j) => ({ i, j, solid: false })))
    grid[127][127].solid = blocked
    return medianMilliseconds(() => findPath({ i: 0, j: 0 }, 127, 127, { grid }), 20)
  }
  results.push({
    scenario: blocked ? 'A*: occupied goal' : 'A*: open diagonal',
    baseline: measure(baseline),
    optimized: measure(optimized),
  })
}

const { getAtlasIndex } = load(app('lib/graphics/frameCache.ts'))
const textures = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`${i}_frame`, {}]))
results.push({
  scenario: 'Atlas: frame lookup among 1000 frames',
  baseline: medianMilliseconds(
    () =>
      Object.keys(textures)
        .sort((a, b) => parseInt(a) - parseInt(b))
        .find(name => parseInt(name) === 500),
    1000
  ),
  optimized: medianMilliseconds(() => getAtlasIndex(textures).byFrame.get(500), 1000),
})
console.table(
  results.map(result => ({
    scenario: result.scenario,
    'baseline ms/query': result.baseline.toFixed(6),
    'optimized ms/query': result.optimized.toFixed(6),
    'ratio (baseline/optimized)': (result.baseline / result.optimized).toFixed(2),
  }))
)
console.log('Local micro-benchmarks only; these ratios do not predict whole-game FPS.')
