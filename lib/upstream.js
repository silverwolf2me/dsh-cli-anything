/**
 * Upstream document access: pinned commit, cache-first fetch, atomic write.
 *
 * The playbook is not vendored: it is fetched from raw.githubusercontent.com at a
 * pinned commit and cached, so a plugin release stays small and an upstream fix can
 * be picked up with `cli_anything_refresh` instead of waiting for a new npm release.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const REPO = 'HKUDS/CLI-Anything'
export const PINNED_COMMIT = '34f519533bc175d2fe287ab8316b0dd99bb9cc43'
export const DOC_PATH = 'cli-anything-plugin/HARNESS.md'

/** Files fetched together; the first is the skill body, the rest are references. */
const DOCS = [
  { key: 'harness', remote: DOC_PATH, file: 'HARNESS.md' },
  { key: 'quickstart', remote: 'cli-anything-plugin/QUICKSTART.md', file: 'QUICKSTART.md' },
  { key: 'contributing', remote: 'CONTRIBUTING.md', file: 'CONTRIBUTING.md' },
]

export function cacheDir(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return path.resolve(configured.trim())
  return path.join(os.homedir(), '.dsh', 'plugins-data', 'dsh-cli-anything')
}

export function rawUrl(commit, remotePath) {
  return `https://raw.githubusercontent.com/${REPO}/${commit}/${remotePath}`
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export function readMeta(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))
  } catch {
    return null
  }
}

/** Local state: which commit is cached, when, and how big. */
export function localState(dir) {
  const meta = readMeta(dir)
  const harness = path.join(dir, 'HARNESS.md')
  const text = readIfExists(harness)
  return {
    dir,
    commit: meta?.commit ?? null,
    fetchedAt: meta?.fetchedAt ?? null,
    bytes: text === null ? 0 : Buffer.byteLength(text, 'utf8'),
    cached: text !== null && text.trim() !== '',
    harnessPath: harness,
  }
}

/** Write every file plus meta.json, replacing atomically per file. */
export function writeDocs(dir, commit, docs) {
  fs.mkdirSync(dir, { recursive: true })
  for (const { file, text } of docs) {
    const target = path.join(dir, file)
    const tmp = `${target}.tmp`
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, target)
  }
  const meta = { repo: REPO, commit, fetchedAt: new Date().toISOString(), files: docs.map(d => d.file) }
  const metaTmp = path.join(dir, 'meta.json.tmp')
  fs.writeFileSync(metaTmp, JSON.stringify(meta, null, 2), 'utf8')
  fs.renameSync(metaTmp, path.join(dir, 'meta.json'))
  return meta
}

async function fetchText(url, signal) {
  const timeout = AbortSignal.timeout(30000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(url, { signal: combined, redirect: 'follow' })
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return await response.text()
}

/** Fetch a whole commit's docs (network, explicit). */
export async function fetchDocs(dir, commit, signal) {
  const docs = []
  for (const entry of DOCS) {
    const text = await fetchText(rawUrl(commit, entry.remote), signal)
    if (entry.key === 'harness' && !text.includes('Phase 1')) {
      throw new Error('fetched HARNESS.md does not look like the playbook (missing "Phase 1")')
    }
    docs.push({ file: entry.file, text })
  }
  const meta = writeDocs(dir, commit, docs)
  return { meta, state: localState(dir) }
}

/** Cache first; fetch only when the pinned commit is not cached yet. */
export async function ensureDocs(dir, commit, signal) {
  const state = localState(dir)
  if (state.cached && state.commit === commit) return { state, source: 'cache' }
  try {
    const { state: fresh } = await fetchDocs(dir, commit, signal)
    return { state: fresh, source: 'network' }
  } catch (error) {
    // offline with an older cache still beats no playbook at all
    if (state.cached) return { state, source: 'stale-cache', error: String(error?.message ?? error) }
    throw error
  }
}
