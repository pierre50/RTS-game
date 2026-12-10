// Run with: node tests/browser/run-render-regressions.cjs
// Open the printed local URL; all GPU assertions report PASS/FAIL on the page.
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const webpack = require('webpack')

const root = path.resolve(__dirname, '../..')
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'rts-render-regressions-'))
const config = require('../../webpack.config')({}, { mode: 'development' })
config.entry = path.join(__dirname, process.argv.includes('--camera') ? 'camera-rendering.ts' : 'render-regressions.ts')
config.output = { path: output, filename: '[name].js', clean: true }
config.plugins = config.plugins.filter(plugin => plugin.constructor.name === 'HtmlWebpackPlugin')
config.devtool = false

webpack(config, (error, stats) => {
  if (error || stats.hasErrors()) {
    console.error(error || stats.toString({ all: false, errors: true }))
    process.exitCode = 1
    return
  }
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' }
  const server = http.createServer((request, response) => {
    let url
    try {
      url = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
    } catch {
      response.writeHead(400).end()
      return
    }
    const base = url.startsWith('/assets/') ? path.join(root, 'public') : output
    const file = path.resolve(base, '.' + (url === '/' ? '/index.html' : url))
    if (!file.startsWith(base + path.sep)) {
      response.writeHead(403).end()
      return
    }
    fs.readFile(file, (error, data) => {
      if (error) {
        response.writeHead(404).end()
        return
      }
      response.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream')
      response.end(data)
    })
  })
  server.listen(0, '127.0.0.1', () => console.log(`Rendering checks: http://127.0.0.1:${server.address().port}`))
  const stop = () =>
    server.close(() => {
      fs.rmSync(output, { recursive: true, force: true })
      process.exit(0)
    })
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
})
