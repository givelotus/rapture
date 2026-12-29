#!/usr/bin/env node
import { spawn, spawnSync } from 'child_process'
import { existsSync, readdirSync } from 'fs'
import { availableParallelism } from 'os'
import { join, resolve } from 'path'

const rootDir = resolve(__dirname, '..')

// Collect all package tsconfig files
const targetConfigs: string[] = []

const packagesDir = join(rootDir, 'packages')
if (existsSync(packagesDir)) {
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const configPath = join(packagesDir, entry.name, 'tsconfig.json')
      if (existsSync(configPath)) {
        targetConfigs.push(configPath)
      }
    }
  }
}

// Strict test-only gate: signer source uses bundler resolution; production stays NodeNext.
const adaptorCompositionConfig = join(
  rootDir,
  'packages/contracts/tsconfig.adaptor-tests.json',
)
if (existsSync(adaptorCompositionConfig))
  targetConfigs.push(adaptorCompositionConfig)

// Explicit negotiation storage entries keep platform globals out of the pure core gate.
for (const name of [
  'tsconfig.storage-browser.json',
  'tsconfig.storage-native.json',
]) {
  targetConfigs.push(join(rootDir, 'packages/swap-protocol', name))
}

const custodyConfig = join(rootDir, 'app/src/accounts/custody/tsconfig.json')
if (existsSync(custodyConfig)) {
  targetConfigs.push(custodyConfig)
}

// The app itself, including its .vue single-file components: only vue-tsc reads those, so this
// project is checked with vue-tsc whichever compiler checks the others.
const appConfig = join(rootDir, 'app/tsconfig.json')
const vueTscBin = join(rootDir, 'node_modules/.bin/vue-tsc')
const vueProjects = new Set<string>()
if (existsSync(appConfig)) {
  targetConfigs.push(appConfig)
  vueProjects.add(appConfig)
}

// Parse CLI flags
const args = process.argv.slice(2)
const forceTsc = args.includes('--tsc')
const forceFast = args.includes('--fast')

const tsgoBin = join(rootDir, 'node_modules/.bin/tsgo')
const tscBin = join(rootDir, 'node_modules/.bin/tsc')

let compilerBin = tscBin
let compilerName = 'tsc'

if (!forceTsc && existsSync(tsgoBin)) {
  compilerBin = tsgoBin
  compilerName = 'tsgo (native Go TypeScript compiler)'
} else if (forceFast && !existsSync(tsgoBin)) {
  console.warn(
    '[typecheck] tsgo binary not found, falling back to standard tsc',
  )
}

console.log(`[typecheck] Using compiler: ${compilerName}`)

// Ensure prerequisite packages that export declarations are built before checking consumers
const cryptoBoxDts = join(rootDir, 'packages/crypto-box/dist/index.d.ts')
if (!existsSync(cryptoBoxDts)) {
  console.log('[typecheck] Emitting declarations for @frank/crypto-box...')
  spawnSync(
    tscBin,
    [
      '-p',
      join(rootDir, 'packages/crypto-box/tsconfig.json'),
      '--pretty',
      'false',
    ],
    {
      cwd: rootDir,
      encoding: 'utf8',
    },
  )
}

console.log(
  `[typecheck] Checking ${targetConfigs.length} TypeScript projects...\n`,
)

interface Result {
  config: string
  passed: boolean
  durationMs: number
  output: string
}

function checkProject(config: string): Promise<Result> {
  const relConfig = config.replace(`${rootDir}/`, '')
  const started = Date.now()
  const projectCompiler = vueProjects.has(config) ? vueTscBin : compilerBin
  return new Promise(done => {
    let output = ''
    const finish = (passed: boolean) => {
      const durationMs = Date.now() - started
      const verdict = passed ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m'
      console.log(`  ${relConfig.padEnd(52)} ${verdict}  (${durationMs}ms)`)
      done({ config: relConfig, passed, durationMs, output })
    }
    const proc = spawn(projectCompiler, ['--project', config, '--noEmit'], {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.stdout.setEncoding('utf8').on('data', text => (output += text))
    proc.stderr.setEncoding('utf8').on('data', text => (output += text))
    // A compiler that cannot start reports `error` and may never report `close`.
    proc.on('error', error => {
      output += String(error)
      finish(false)
    })
    proc.on('close', code => {
      if (proc.pid !== undefined) finish(code === 0)
    })
  })
}

async function main() {
  const startTime = Date.now()

  // The projects do not depend on each other. The app takes the longest by far, so it starts first;
  // at most four run at once, because each compiler needs its own memory.
  const waiting = [...targetConfigs].reverse()
  const results: Result[] = []
  await Promise.all(
    Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift())
        results.push(await checkProject(next))
    }),
  )

  const totalDurationSec = ((Date.now() - startTime) / 1000).toFixed(2)
  const failures = results.filter(r => !r.passed)

  console.log(`\n------------------------------------------------------------`)
  console.log(
    `Total: ${targetConfigs.length} checked, ${targetConfigs.length - failures.length} passed, ${failures.length} failed in ${totalDurationSec}s`,
  )
  console.log(`------------------------------------------------------------`)

  if (failures.length > 0) {
    console.error(`\nFailures encountered:\n`)
    for (const failure of failures) {
      console.error(`\x1b[31m=== ${failure.config} ===\x1b[0m`)
      console.error(failure.output.trim())
      console.error(`\n`)
    }
    process.exit(1)
  } else {
    console.log(`\x1b[32mALL TYPECHECKS PASSED\x1b[0m\n`)
  }
}

void main()
