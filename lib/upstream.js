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
  // Some networks reset BOTH GitHub hosts above; this third-party relay only
  // forwards the public document read. Set `mirrors` explicitly to opt out.
  'https://ghfast.top/https://raw.githubusercontent.com/{repo}/{commit}/{path}',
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
 * Turn mirror failures into advice the caller can act on.
 *
 * The common false alarm: a commit pushed minutes ago is not indexed by the CDN
 * yet, so jsDelivr answers 404 while the commit is perfectly valid. Without this
 * hint an agent reads "every mirror failed" and concludes the pin is broken.
 */
export function fetchHint(attempts, commit) {
  const messages = attempts.map(a => a.message ?? '')
  const has404 = messages.some(m => /HTTP 404/.test(m))
  const netDown = messages.some(m => /timeout|abort|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|socket hang up/i.test(m))

  if (has404) {
    const lines = [
      `At least one mirror answered 404 for commit ${commit}. Most likely:`,
      '  • the commit is too new — jsDelivr indexes new commits with a delay (minutes to ~15 min),',
      '    so raw.githubusercontent.com can serve it while cdn.jsdelivr.net still 404s. This is',
      '    NOT a broken pin; wait and retry, or pin an older commit;',
      '  • or the commit id is wrong / the branch was force-pushed.',
      '',
      'Fix: wait 5–15 min and retry · pin an older commit · add a proxy that fetches GitHub',
      'on demand to `mirrors` (e.g. https://ghproxy.net/https://raw.githubusercontent.com/{repo}/{commit}/{path}).',
    ]
    if (netDown) {
      lines.push(
        '',
        'Note: another mirror was unreachable too (timeout / DNS / connection) — if you are in',
        'mainland China, raw.githubusercontent.com is often blocked; keep cdn.jsdelivr.net in the',
        'chain. A cached copy, if present, keeps working on its older commit.'
      )
    }
    return lines.join('\n')
  }

  if (netDown) {
    return [
      'The mirrors were unreachable (timeout / DNS / connection). In mainland China',
      'raw.githubusercontent.com is often blocked; keep cdn.jsdelivr.net in the chain or',
      'add your own proxy to `mirrors` in cordis.patch.yml.',
      'If a cached copy already exists, the skill keeps working on that older commit.',
    ].join('\n')
  }
  if (messages.some(m => /missing "Phase 1"/.test(m))) {
    return 'A mirror answered with something that is not the playbook (proxy error page?). Check the mirror template.'
  }
  return 'See the per-mirror errors above; adjust `mirrors` in cordis.patch.yml or retry later.'
}

/**
 * Fetch a whole commit's docs, trying every mirror until one serves all files.
 * Throws an Error carrying `attempts` and `hint`, so a refresh failure says exactly
 * which hosts were tried and what to do next.
 */
export async function fetchDocs(dir, commit, options = {}) {
  const { signal, mirrors } = options
  const templates = mirrorTemplates(mirrors)
  const attempts = []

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
      // keep the resolved URL, not the raw template: readers debug with this
      attempts.push({
        template,
        url: mirrorUrl(template, commit, DOCS[0].remote),
        message: String(error?.message ?? error),
      })
    }
  }

  const failure = new Error(
    `every mirror failed for ${commit}:\n  ${attempts.map(a => `${a.url} → ${a.message}`).join('\n  ')}`
  )
  failure.attempts = attempts
  failure.hint = fetchHint(attempts, commit)
  throw failure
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
