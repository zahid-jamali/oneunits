#!/usr/bin/env node
// Applies db/migrations/NNNN_name.sql files through the Zinprex migrations API.
//
//   npm run db:migrate              dry run only (?dryRun=true) for every pending file
//   npm run db:migrate -- --apply   dry run, then apply each pending file in order
//
// Needs ZINPREX_SCHEMA_KEY: a separate key with the schema:write scope. It is read from
// the environment or from .env.migrate / .env and is NEVER bundled into the frontend
// (Vite only exposes VITE_* variables). The database id comes from
// VITE_ZINPREX_DATABASE_ID or ZINPREX_DATABASE_ID.
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const apply = process.argv.includes('--apply')

function loadEnvFile(name) {
  const file = join(root, name)
  if (!existsSync(file)) return {}
  return Object.fromEntries(
    readFileSync(file, 'utf8').split(/\r?\n/)
      .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
      .map((l) => {
        const i = l.indexOf('=')
        return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]
      })
  )
}

const env = { ...loadEnvFile('.env'), ...loadEnvFile('.env.migrate'), ...process.env }
const KEY = env.ZINPREX_SCHEMA_KEY
const DB = env.ZINPREX_DATABASE_ID || env.VITE_ZINPREX_DATABASE_ID
const BASE = (env.ZINPREX_BASE_URL || env.VITE_ZINPREX_BASE_URL || 'https://api.zinprex.com/v1').replace(/\/$/, '')

if (!KEY) {
  console.error('ZINPREX_SCHEMA_KEY is not set (put it in .env.migrate or the environment).')
  process.exit(1)
}
if (!DB) {
  console.error('Database id is not set (VITE_ZINPREX_DATABASE_ID or ZINPREX_DATABASE_ID).')
  process.exit(1)
}

// Statements the migrations API does not accept in a file
const FORBIDDEN = /\b(BEGIN|COMMIT|ROLLBACK|GRANT|REVOKE)\b|\bDO\s+(\$|LANGUAGE)|^\s*SET\s/im

const dir = join(root, 'db', 'migrations')
const files = readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(f)).sort()

async function call(path, init = {}) {
  const res = await fetch(`${BASE}/databases/${DB}${path}`, {
    ...init,
    headers: { 'x-api-key': KEY, 'Content-Type': 'application/json', ...init.headers },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body?.status === 'error') {
    const err = new Error(`${res.status} ${body?.code || ''} ${body?.message || ''}`.trim())
    err.body = body
    throw err
  }
  return body
}

async function appliedNames() {
  const names = new Set()
  for (let page = 1; page < 50; page++) {
    const res = await call(`/migrations?page=${page}&limit=100`)
    for (const m of res.migrations || []) if (m?.name) names.add(m.name)
    if (!res.hasNext) break
  }
  return names
}

const done = await appliedNames()
const pending = files.filter((f) => !done.has(f.replace(/\.sql$/, '')))
if (!pending.length) {
  console.log('No pending migrations.')
  process.exit(0)
}

for (const file of pending) {
  const name = file.replace(/\.sql$/, '')
  const sql = readFileSync(join(dir, file), 'utf8')
  if (FORBIDDEN.test(sql.replace(/--.*$/gm, ''))) {
    console.error(`${file}: contains BEGIN/COMMIT/DO/GRANT/SET, which is not allowed. Stopping.`)
    process.exit(1)
  }
  try {
    const dry = await call('/migrations?dryRun=true', { method: 'POST', body: JSON.stringify({ name, sql }) })
    console.log(`${name}: dry run OK`, dry?.message ? `(${dry.message})` : '')
    if (!apply) continue
    const res = await call('/migrations', { method: 'POST', body: JSON.stringify({ name, sql }) })
    console.log(`${name}: applied`, res?.message ? `(${res.message})` : '')
  } catch (e) {
    console.error(`${name}: FAILED ${e.message}`)
    if (e.body?.details) console.error(JSON.stringify(e.body.details, null, 2))
    process.exit(1)
  }
}
if (!apply) console.log('\nDry run only. Re-run with --apply to apply.')
