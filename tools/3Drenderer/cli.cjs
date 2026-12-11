#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
const path = require('node:path')

const result = spawnSync(process.env.PYTHON || 'python3', [path.join(__dirname, 'pipeline.py'), ...process.argv.slice(2)], {
  stdio: 'inherit',
})
if (result.error) console.error(`3Drenderer: ${result.error.message}. Install Python 3 or set PYTHON.`)
process.exit(result.status ?? 1)
