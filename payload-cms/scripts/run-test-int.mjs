// Entry point for `pnpm test:int`.
//
// The suite needs a MongoDB server. When no URI is configured (Vercel CI runs
// the `ci`-tagged Turborepo tasks but gives `test:int` no database), say so in
// one line and exit 0 instead of turning every branch red for a missing
// environment. With a URI set, run Vitest exactly as before.
import 'dotenv/config'

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { integrationTestSkipMessage } from './test-int-gate.mjs'

const skipMessage = integrationTestSkipMessage()
if (skipMessage) {
  console.log(skipMessage)
  process.exit(0)
}

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const vitest = path.join(packageRoot, 'node_modules', '.bin', 'vitest')
const child = spawn(vitest, ['run', '--config', './vitest.config.mts', ...process.argv.slice(2)], {
  cwd: packageRoot,
  env: process.env,
  stdio: 'inherit',
})

child.on('error', (error) => {
  console.error(`[test:int] Could not start Vitest: ${error.message}`)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 1)
})
