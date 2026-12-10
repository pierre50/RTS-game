const fs = require('node:fs')
const path = require('node:path')
const babel = require('@babel/core')

module.exports = function loadTypeScript(filename, mocks = {}, cache = new Map()) {
  filename = path.resolve(filename)
  if (cache.has(filename)) return cache.get(filename).exports
  const module = { exports: {} }
  cache.set(filename, module)
  const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    presets: [
      ['@babel/preset-env', { targets: { node: 'current' }, modules: 'commonjs' }],
      ['@babel/preset-typescript', { allowDeclareFields: true }],
    ],
  })
  new Function('module', 'exports', 'require', code)(module, module.exports, request => {
    if (Object.hasOwn(mocks, request)) return mocks[request]
    const relative = path.resolve(path.dirname(filename), request + '.ts')
    if (request.startsWith('.') && fs.existsSync(relative)) return moduleLoader(relative)
    return require(request)
  })
  function moduleLoader(file) {
    return require('./load-ts.cjs')(file, mocks, cache)
  }
  return module.exports
}
