/**
 * Upstream document access: pinned commit, cache-first fetch, mirror fallback.
 *
 * The playbook is not vendored: it is fetched at a pinned commit and cached, so a
 * plugin release stays small and an upstream fix can be picked up with
 * `cli_anything_refresh` instead of waiting for a new npm release.
 *
 * Fetch order (first one that returns every file wins):
 *   1. raw.githubusercontent.com   — canonical, blocked in some networks
 *   2. cdn.jsdelivr.net/gh         — GitHub-backed CDN, usually reachable there
 *   3. anything in the `mirrors` config (replaces the list above when non-empty)
 *
 * A template uses `{repo}`, `{commit}` and `{path}` placeholders.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const REPO = 'HKUDS/CLI-Anything'
export const PINNED_COMMIT = '34f519533bc175d2fe287ab8316b0dd99bb9cc43'
export const DOC_PATH = 'cli-anything-plugin/HARNESS.md'

export const DEFAULT_MIRRORS = [
  'https://raw.githubusercontent.com/{repo}/{commit}/{path}',
  'https://cdn.jsdelivr.net/gh/{repo}@{commit}/{path}',
]

/** Files fetched together; the first is the skill body, the rest are references. */
const DOCS = [
  { key: 'harness', remote: DOC_PATH, file: 'HARNESS.md', mustContain: 'Phase 1' },
  { key: 'quickstart', remote: 'cli-anything-plugin/QUICKSTART.md', file: 'QUICKSTART.md' },
  { key: 'contributing', remote: 'CONTRIBUTING.md', file: 'CONTRIBUTING.md' },
]

const REQUEST_TIMEOUT_MS = 12000

export function cacheDir(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return path.resolve(configured.trim())
  return path.join(os.homedir(), '.dsh', 'plugins-data', 'dsh-cli-anything')
}

/** Configured templates replace the defaults; an empty value keeps the defaults. */
export function mirrorTemplates(configured) {
  const custom = Array.isArray(configured)
    ? configured.filter(t => typeof t === 'string' && t.trim() !== '').map(t => t.trim())
    : []
  return custom.length > 0 ? custom : DEFAULT_MIRRORS
}

export function mirrorUrl(template, commit, remotePath) {
  return template
    .replaceAll('{repo}', REPO)
    .replaceAll('{commit}', commit)
    .replaceAll('{path}', remotePath)
}

export function rawUrl(commit, remotePath) {
  return mirrorUrl(DEFAULT_MIRRORS[0], commit, remotePath)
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

/** Local state: which commit is cached, from where, when, and how big. */
export function localState(dir) {
  const meta = readMeta(dir)
  const harness = path.join(dir, 'HARNESS.md')
  const text = readIfExists(harness)
  return {
    dir,
    commit: meta?.commit ?? null,
    fetchedAt: meta?.fetchedAt ?? null,
    source: meta?.source ?? null,
    bytes: text === null ? 0 : Buffer.byteLength(text, 'utf8'),
    cached: text !== null && text.trim() !== '',
    harnessPath: harness,
  }
}

/** Write every file plus meta.json, replacing atomically per file. */
export function writeDocs(dir, commit, docs, source) {
  fs.mkdirSync(dir, { recursive: true })
  for (const { file, text } of docs) {
    const target = path.join(dir, file)
    const tmp = `${target}.tmp`
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, target)
  }
  const meta = {
    repo: REPO,
    commit,
    fetchedAt: new Date().toISOString(),
    source: source ?? null,
    files: docs.map(d => d.file),
  }
  const metaTmp = path.join(dir, 'meta.json.tmp')
  fs.writeFileSync(metaTmp, JSON.stringify(meta, null, 2), 'utf8')
  fs.renameSync(metaTmp, path.join(dir, 'meta.json'))
  return meta
}

async function fetchText(url, signal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  const response = await fetch(url, { signal: combined, redirect: 'follow' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.text()
}

/**
 * Fetch a whole commit's docs, trying every mirror until one serves all files.
 * Throws an Error whose message lists each attempt, so a refresh failure says
 * exactly which hosts were tried.
 */
export async function fetchDocs(dir, commit, options = {}) {
  const { signal, mirrors } = options
  const templates = mirrorTemplates(mirrors)
  const failures = []

  for (const template of templates) {
    try {
      const docs = []
      for (const entry of DOCS) {
        const text = await fetchText(mirrorUrl(template, commit, entry.remote), signal)
        if (entry.mustContain && !text.includes(entry.mustContain)) {
          throw new Error(`${entry.file} looks wrong (missing "${entry.mustContain}")`)
        }
        docs.push({ file: entry.file, text })
      }
      const meta = writeDocs(dir, commit, docs, template)
      return { meta, state: localState(dir) }
    } catch (error) {
      if (signal?.aborted) throw error
      failures.push(`${template} → ${String(error?.message ?? error)}`)
    }
  }

  throw new Error(`every mirror failed for ${commit}:\n  ${failures.join('\n  ')}`)
}

/** Cache first; fetch only when the pinned commit is not cached yet. */
export async function ensureDocs(dir, commit, options = {}) {
  const state = localState(dir)
  if (state.cached && state.commit === commit) return { state, source: 'cache' }
  try {
    const { state: fresh } = await fetchDocs(dir, commit, options)
    return { state: fresh, source: 'network' }
  } catch (error) {
    // offline with an older cache still beats no playbook at all
    if (state.cached) return { state, source: 'stale-cache', error: String(error?.message ?? error) }
    throw error
  }
}
