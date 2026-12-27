#!/usr/bin/env node
// Guard the production container bases against mutable tags.
//
// A tag like `node:26.14.0-alpine` or `mongo:9` can be re-pushed under the same
// name, so two builds of the same commit may run different images. Every
// production base in scope must name a specific digest:
//
//   - payload-cms/Dockerfile: every `FROM node...` stage
//   - docker-compose.yml and docker-compose.portainer.yml: the `mongo` service
//
// Digest updates are always allowed; only a missing `@sha256:<64 hex>` fails.
// The intentional `ghcr.io/...-cms:latest` tag in the deploy compose files is
// out of scope and not inspected.
//
// Plain Node with no dependencies so CI can run it before install.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DOCKERFILE = join(ROOT, 'payload-cms', 'Dockerfile')
const COMPOSE_FILES = [
  join(ROOT, 'docker-compose.yml'),
  join(ROOT, 'docker-compose.portainer.yml'),
]

const DIGEST = /@sha256:[0-9a-f]{64}$/

/** Dockerfile instructions with continuations joined. */
function readInstructions(source) {
  const instructions = []
  let current = ''

  for (const raw of source.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd()
    if (!line.trim()) continue
    if (line.endsWith('\\')) {
      current += `${line.slice(0, -1).trim()} `
      continue
    }
    instructions.push(`${current}${line}`.trim())
    current = ''
  }
  if (current.trim()) instructions.push(current.trim())

  return instructions
}

/** Image references for `FROM node...` stages that are not digest-pinned. */
function unpinnedNodeBases(source) {
  const unpinned = []
  for (const instruction of readInstructions(source)) {
    const match = instruction.match(/^FROM\s+(?:--platform=\S+\s+)?(?:--\S+\s+)*(\S+)/i)
    if (!match) continue
    const image = match[1]
    if (!/^(?:docker\.io\/library\/)?node(?=[:@]|$)/i.test(image)) continue
    if (!DIGEST.test(image)) unpinned.push(image)
  }
  return unpinned
}

/** Image references for the `mongo` service that are not digest-pinned. */
function unpinnedMongoImages(source) {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => /^\s+mongo:\s*(?:#.*)?$/.test(line))
  if (start === -1) return ['missing mongo service']

  const serviceIndent = lines[start].match(/^\s*/)[0].length
  const unpinned = []
  let foundImage = false

  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const indent = line.match(/^\s*/)[0].length
    // A sibling service or top-level section ends the block.
    if (indent <= serviceIndent) break
    const match = trimmed.match(/^image:\s*['"]?([^'"\s#]+)['"]?/)
    if (!match) continue
    foundImage = true
    const image = match[1]
    if (!/^(?:docker\.io\/library\/)?mongo(?=[:@]|$)/i.test(image)) continue
    if (!DIGEST.test(image)) unpinned.push(image)
  }

  if (!foundImage) return ['missing image for mongo service']
  return unpinned
}

function selfTest() {
  const cases = [
    ['node:26.14.0-alpine', true],
    [`node:26.14.0-alpine@sha256:${'a'.repeat(64)}`, false],
    [`node:26.14.0-alpine@sha256:${'a'.repeat(63)}`, true],
    [`node:27.0.0-alpine@sha256:${'b'.repeat(64)}`, false],
  ]
  for (const [ref, shouldFail] of cases) {
    const failed = unpinnedNodeBases(`FROM ${ref} AS base\n`).length > 0
    if (failed !== shouldFail) {
      throw new Error(`self-test Dockerfile case ${ref}: expected fail=${shouldFail}`)
    }
  }

  const composeCases = [
    ['  mongo:\n    image: mongo:9\n', true],
    [`  mongo:\n    image: mongo:9@sha256:${'a'.repeat(64)}\n`, false],
    [`  mongo:\n    image: mongo:9.1@sha256:${'b'.repeat(64)}\n`, false],
    ['  mongo:\n    restart: unless-stopped\n', true],
  ]
  for (const [yml, shouldFail] of composeCases) {
    const failed = unpinnedMongoImages(yml).length > 0
    if (failed !== shouldFail) {
      throw new Error(`self-test compose case ${JSON.stringify(yml)}: expected fail=${shouldFail}`)
    }
  }

  // The ghcr :latest CMS image is out of scope and must not be flagged.
  const portainer = `  cms:\n    image: ghcr.io/x/cms:latest\n\n  mongo:\n    image: mongo:9@sha256:${'c'.repeat(64)}\n`
  if (unpinnedMongoImages(portainer).length > 0) {
    throw new Error('self-test: ghcr cms :latest should not be flagged')
  }

  console.log('check-image-pins: self-test passed')
}

if (process.argv.includes('--self-test')) {
  selfTest()
  process.exit(0)
}

let failed = false

const dockerfileUnpinned = unpinnedNodeBases(readFileSync(DOCKERFILE, 'utf8'))
if (dockerfileUnpinned.length > 0) {
  failed = true
  for (const image of dockerfileUnpinned) {
    console.error(
      `check-image-pins: payload-cms/Dockerfile uses unpinned node base "${image}" ` +
        '(expected node:<tag>@sha256:<digest>)',
    )
  }
}

for (const file of COMPOSE_FILES) {
  const unpinned = unpinnedMongoImages(readFileSync(file, 'utf8'))
  if (unpinned.length > 0) {
    failed = true
    for (const image of unpinned) {
      console.error(
        `check-image-pins: ${file.slice(ROOT.length + 1)} mongo service is unpinned (${image}) ` +
          '(expected mongo:<tag>@sha256:<digest>)',
      )
    }
  }
}

if (failed) process.exit(1)
console.log('check-image-pins: Dockerfile node base and compose mongo images are digest-pinned')
