import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { integrationTestSkipMessage, URI_VARIABLES } from '../../scripts/test-int-gate.mjs'

// Pins the honest skip in `scripts/run-test-int.mjs`: a green `test:int` without
// a database must come with the loud skip line, not from a deleted check.
const packageRoot = path.resolve(import.meta.dirname, '../..')

function withoutMongoUri() {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of URI_VARIABLES) {
    env[name] = ''
  }
  // Do not let a developer's .env supply the URI that the test just cleared.
  env.DOTENV_CONFIG_PATH = path.join(packageRoot, '.env.test-int-does-not-exist')
  return env
}

describe('test:int entry point', () => {
  it('names the missing variable and says the suite did not run', () => {
    const message = integrationTestSkipMessage({})

    expect(message).toContain('MONGODB_URI')
    expect(message).toContain('not set')
    expect(message).toContain('suite was not run')
  })

  it.each(URI_VARIABLES)('runs when %s is set', (name) => {
    expect(integrationTestSkipMessage({ [name]: 'mongodb://127.0.0.1:27017/example' })).toBeNull()
  })

  it('is the script `pnpm test:int` uses', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>
    }

    expect(pkg.scripts['test:int']).toContain('scripts/run-test-int.mjs')
  })

  it('exits 0 with the skip line when no URI is configured', () => {
    const result = spawnSync(process.execPath, ['scripts/run-test-int.mjs'], {
      cwd: packageRoot,
      env: withoutMongoUri(),
      encoding: 'utf8',
      timeout: 30_000,
    })

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('MONGODB_URI')
    expect(result.stdout).toContain('SKIPPING')
  })
})
