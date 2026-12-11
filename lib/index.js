/**
 * dsh-cli-anything — Host half.
 *
 * Registers:
 *   · one runtime skill ("cli-anything"): the upstream 7-phase playbook at a pinned
 *     commit plus a DSH adapter (platform mapping + nine pitfalls found in real builds)
 *   · cli_anything_status  — what is cached, at which commit, where
 *   · cli_anything_refresh — pull a newer upstream commit into the cache
 *
 * Design rules:
 *   · apply() never blocks on the network: the first fetch happens lazily, and a
 *     cached copy is always preferred so an offline machine still has the playbook
 *   · every registration goes through ctx.inject / ctx.effect so unloading cleans up
 *   · no failure here may break harness startup
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_MIRRORS,
  PINNED_COMMIT,
  REPO,
  cacheDir,
  ensureDocs,
  fetchDocs,
  localState,
  mirrorTemplates,
  readMeta,
} from './upstream.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ADAPTER = readText(path.join(HERE, 'adapter.md')) ?? ''

const DEFAULTS = {
  commit: PINNED_COMMIT,
  cacheDir: '',
  mirrors: [],
  register: true,
}

const STATUS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', description: '给模型看的紧凑文本' },
    ok: { type: 'boolean' },
    commit: { type: 'string' },
    cached: { type: 'boolean' },
    bytes: { type: 'integer' },
    path: { type: 'string' },
  },
  required: ['text', 'ok', 'commit', 'cached', 'bytes', 'path'],
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** Host of a mirror template, for display. */
function hostOf(template) {
  if (!template) return '—'
  const match = /^https?:\/\/([^/]+)/.exec(String(template))
  return match ? match[1] : String(template)
}

function makeLog(root) {  return (level, message) => {
    try {
      const logger = root?.logger
      if (logger && typeof logger[level] === 'function') logger[level]('[cli-anything] ' + message)
      else if (level === 'warn' || level === 'error') console.error('[cli-anything] ' + message)
    } catch {
      /* logging must never break the plugin */
    }
  }
}

/** AbortSignal that also fires on a timeout, without requiring AbortSignal.any. */
function timedSignal(ms, upstream) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`timeout after ${ms}ms`)), ms)
  const forward = () => controller.abort(upstream.reason)
  if (upstream) {
    if (upstream.aborted) forward()
    else upstream.addEventListener('abort', forward, { once: true })
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer)
      if (upstream) upstream.removeEventListener('abort', forward)
    },
  }
}

function toolResult(text, extra) {
  return { text: String(text ?? ''), ok: extra?.ok ?? true, ...extra }
}

function makeTool(spec) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    timeoutMs: 45000,
    output: {
      schema: STATUS_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    isConcurrencySafe: () => spec.name !== 'cli_anything_refresh',
    async execute(args, exec) {
      // forward the host's cancellation so a slow fetch dies with the call
      return await spec.run(args ?? {}, exec)
    },
  }
}

/** Skill body = DSH adapter first (it changes the procedure), then upstream playbook. */
function buildSkillBody(harnessText, state) {
  const header = [
    '# CLI-Anything — build an agent-native CLI for a software or codebase',
    '',
    `上游：https://github.com/${REPO} @ ${state?.commit ?? 'unknown'}`,
    '',
    '用法：本技能把「任意软件/代码库 → agent 能用的 CLI」的 7 阶段规程带进 DSH。',
    '先读第 1 段（DSH 适配层），再严格按第 2 段（上游 HARNESS.md）执行。',
    '',
  ].join('\n')
  const body = harnessText && harnessText.trim() !== ''
    ? harnessText
    : '（上游 HARNESS.md 尚未缓存：先调 cli_anything_refresh，或运行一次 cli_anything_status 查看路径。）'
  return `${header}\n${ADAPTER}\n\n---\n\n${body}\n`
}

export function apply(root, rawConfig) {
  const cfg = { ...DEFAULTS, ...(rawConfig ?? {}) }
  const log = makeLog(root)
  const dir = cacheDir(cfg.cacheDir)
  const commit = typeof cfg.commit === 'string' && cfg.commit.trim() !== '' ? cfg.commit.trim() : PINNED_COMMIT
  let providerControl = null

  const state = localState(dir)
  log('info', state.cached
    ? `缓存可用：${state.harnessPath}（${state.bytes} 字节，commit ${state.commit ?? 'unknown'}）`
    : '上游规程尚未缓存，首次调用技能时拉取')

  /* ------------------------------------------------------------- tools ---- */

  const tools = [
    makeTool({
      name: 'cli_anything_status',
      description:
        'CLI-Anything 插件状态：锁定的上游 commit、本地缓存是否就绪、由哪个镜像提供过、缓存路径与大小，以及技能是否已注册。'
        + '准备用 cli-anything 技能造 CLI 之前先调它；离线时也能看出有没有可用缓存。',
      parameters: { type: 'object', additionalProperties: false, properties: {} },
      run() {
        const now = localState(dir)
        const mirrors = mirrorTemplates(cfg.mirrors)
        const lines = [
          `repo        ${REPO}`,
          `commit      ${commit}`,
          `cached      ${now.cached ? 'yes' : 'no'}${now.commit && now.commit !== commit ? ` (cache is ${now.commit})` : ''}`,
          `bytes       ${now.bytes}`,
          `path        ${now.harnessPath}`,
          `served by   ${hostOf(now.source)}`,
          `mirrors     ${mirrors.length}${cfg.mirrors?.length ? ' (custom)' : ' (default chain)'}`,
          `adapter     ${ADAPTER ? 'bundled' : 'MISSING'}`,
          `skill       ${cfg.register ? 'registered via provider' : 'disabled by config'}`,
        ]
        if (now.cached && now.commit && now.commit !== commit) {
          lines.push('note        缓存是旧 commit；要跟上锁定版本请调 cli_anything_refresh')
        }
        if (!now.cached) {
          lines.push('note        尚无缓存：技能仍然可用（正文只有内置适配层），拉取成功后自动补上 7 阶段规程')
          lines.push('            重试：cli_anything_refresh；网络受限时在 config 里配 mirrors')
        }
        return toolResult(lines.join('\n'), {
          ok: now.cached && Boolean(ADAPTER),
          commit,
          cached: now.cached,
          bytes: now.bytes,
          path: now.harnessPath,
        })
      },
    }),

    makeTool({
      name: 'cli_anything_refresh',
      description:
        '把上游 CLI-Anything 的规程文档拉到指定 commit（默认沿用锁定 commit），写入本地缓存并让技能目录失效重建。'
        + '按镜像顺序尝试（raw.githubusercontent.com → cdn.jsdelivr.net → ghfast.top，可用 mirrors 配置覆盖），'
        + '全部失败才报错；上游有更新、或首次使用前需要预热时调它。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          commit: { type: 'string', description: '要拉取的 commit SHA；留空 = 用当前锁定值' },
        },
      },
      async run(args, exec) {
        const target = typeof args.commit === 'string' && args.commit.trim() !== '' ? args.commit.trim() : commit
        // 40s budget inside the declared 45s tool timeout: the two must not disagree
        const guard = timedSignal(40000, exec?.signal)
        try {
          const { meta, state: fresh } = await fetchDocs(dir, target, {
            signal: guard.signal,
            mirrors: cfg.mirrors,
          })
          try {
            providerControl?.invalidate()
          } catch {
            /* ignore */
          }
          log('info', `已更新上游规程到 ${target}（${fresh.bytes} 字节）`)
          return toolResult(
            [
              `repo      ${REPO}`,
              `commit    ${meta.commit}`,
              `served by ${hostOf(meta.source)}`,
              `template  ${meta.source ?? 'unknown'}`,
              `fetchedAt ${meta.fetchedAt}`,
              `bytes     ${fresh.bytes}`,
              `path      ${fresh.harnessPath}`,
              '',
              '技能内容已重建；下一次 skill 调用会读到新版本。',
            ].join('\n'),
            { ok: true, commit: meta.commit, cached: true, bytes: fresh.bytes, path: fresh.harnessPath },
          )
        } catch (error) {
          if (guard.signal.aborted) throw error
          const now = localState(dir)
          log('warn', `拉取 ${target} 失败：${String(error?.message ?? error)}`)
          return toolResult(
            [
              `拉取失败：commit ${target}`,
              '',
              String(error?.message ?? error),
              '',
              '怎么办：',
              String(error?.hint ?? '检查网络，或调整 cordis.patch.yml 里的 mirrors。'),
              '',
              now.cached
                ? `本地还有缓存（${now.bytes} 字节，commit ${now.commit}），技能继续用旧版本，不会失效。`
                : '本地没有缓存：技能正文会退回内置的最小说明，直到有一次拉取成功。',
            ].join('\n'),
            { ok: false, commit: target, cached: now.cached, bytes: now.bytes, path: now.harnessPath },
          )
        } finally {
          guard.dispose()
        }
      },
    }),
  ]

  root.inject(['tools'], (ctx) => {
    for (const tool of tools) {
      try {
        ctx.tools.register(tool)
      } catch (error) {
        log('warn', `注册工具 ${tool.name} 失败：${String(error?.message ?? error)}`)
      }
    }
    log('info', `已注册 ${tools.length} 个工具`)
  })

  /* ------------------------------------------------------------- skill ---- */

  if (cfg.register !== false) {
    root.inject(['skills'], (ctx) => {
      ctx.skills.registerProvider((control) => {
        providerControl = control
        return {
          name: 'cli-anything',
          async list(options) {
            // One candidate builder, so a failed fetch still yields a usable skill:
            // the bundled adapter alone is worth offering, and hiding it here was
            // the 0.2.x failure where the skill silently vanished from the catalog.
            const candidate = (state) => ({
              name: 'cli-anything',
              description:
                '把任意软件或代码库变成 agent 能用的 CLI：读源码 → 设计命令组 → 实现 → 写测试 → 生成 SKILL.md，'
                + '附 DSH 适配层与九条实战坑。需要给某个软件/项目造 CLI 时使用。',
              whenToUse:
                '用户要求给某个软件、开源项目或内部工具做 CLI／让 agent 能操作它／批量自动化某个桌面软件时。',
              invocation: { modelInvocable: true, userInvocable: true },
              source: 'runtime',
              provider: 'cli-anything',
              rank: 100,
              resourceBase: { kind: 'directory', path: dir },
              locator: {
                commit: state?.commit ?? commit,
                path: state?.harnessPath ?? path.join(dir, 'HARNESS.md'),
              },
            })

            try {
              const guard = timedSignal(20000, options?.signal ?? control.signal)
              try {
                const { state: doc } = await ensureDocs(dir, commit, {
                  signal: guard.signal,
                  mirrors: cfg.mirrors,
                })
                return [candidate(doc)]
              } finally {
                guard.dispose()
              }
            } catch (error) {
              log('warn', `拉取上游规程失败，技能退回适配层正文：${String(error?.message ?? error)}`)
              return [candidate(localState(dir))]
            }
          },
          async get(candidate) {
            const harnessPath = candidate?.locator?.path
            const harnessText = harnessPath ? readText(harnessPath) : null
            if (!harnessText) {
              return {
                name: candidate.name,
                description: candidate.description,
                whenToUse: candidate.whenToUse,
                invocation: candidate.invocation,
                source: 'runtime',
                provider: 'cli-anything',
                resourceBase: { kind: 'directory', path: dir },
                content: buildSkillBody('', { commit: candidate?.locator?.commit }),
              }
            }
            return {
              name: candidate.name,
              description: candidate.description,
              whenToUse: candidate.whenToUse,
              invocation: candidate.invocation,
              source: 'runtime',
              provider: 'cli-anything',
              resourceBase: { kind: 'directory', path: dir },
              content: buildSkillBody(harnessText, { commit: candidate?.locator?.commit }),
            }
          },
        }
      })
      log('info', `已注册 cli-anything 技能（provider，commit ${commit}）`)
    })
  }

  /* ---------------------------------------------------- warm-up (lazy) ---- */

  // No await: a slow network must not delay harness startup.
  if (!state.cached || state.commit !== commit) {
    const guard = timedSignal(30000, undefined)
    ensureDocs(dir, commit, { signal: guard.signal, mirrors: cfg.mirrors })
      .then(({ source }) => log('info', `预热完成（${source}）`))
      .catch((error) => log('warn', `预热失败，首次使用时重试：${String(error?.message ?? error)}`))
      .finally(() => guard.dispose())
  }
}
