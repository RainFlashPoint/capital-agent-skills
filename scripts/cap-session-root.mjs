#!/usr/bin/env node

import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { link, lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { handoffRepositoryIdentity, parseIncomingHandoff } from './cap-history-recon.mjs'

const SESSION_KEYS = [
  ['capital-agent', 'CAPITAL_AGENT_RUNTIME_SESSION_ID'],
  ['codex-thread', 'CODEX_THREAD_ID'],
  ['codex-session', 'CODEX_SESSION_ID'],
  ['claude-session', 'CLAUDE_CODE_SESSION_ID'],
]

function gitRoot(candidate = '.') {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: resolve(candidate),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  return root
}

function gitValue(candidate, args) {
  try {
    return execFileSync('git', args, {
      cwd: resolve(candidate),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return ''
  }
}

async function canonicalGitRoot(candidate = '.') {
  return realpath(gitRoot(candidate))
}

function comparablePath(value = '') {
  const normalized = String(value).replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isInside(child, parent) {
  const current = comparablePath(child)
  const root = comparablePath(parent)
  return current.startsWith(`${root}/`)
}

async function projectIdentity(repoRoot) {
  return handoffRepositoryIdentity(repoRoot)
}

function sessionIdentity(environment = {}) {
  for (const [kind, name] of SESSION_KEYS) {
    const value = String(environment[name] || '').trim()
    if (value) return { kind, value }
  }
  return null
}

function defaultRegistryRoot(environment = {}) {
  return resolve(String(environment.CAPITAL_AGENT_SESSION_LOCK_DIR || join(tmpdir(), 'capital-agent', 'session-roots')))
}

async function ensureSafeRegistry(registryRoot) {
  await mkdir(registryRoot, { recursive: true, mode: 0o700 })
  const info = await lstat(registryRoot)
  if (info.isSymbolicLink()) throw new Error('session_root_registry_symlink')
  if (!info.isDirectory()) throw new Error('session_root_registry_not_directory')
  return realpath(registryRoot)
}

async function writeLockOnce(path, payload) {
  const temp = join(resolve(path, '..'), `.${process.pid}.${randomUUID()}.tmp`)
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(payload)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await link(temp, path)
    return true
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    return false
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function replaceLock(path, payload) {
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('session_root_lock_unsafe_type')
  const temp = join(resolve(path, '..'), `.${process.pid}.${randomUUID()}.switch.tmp`)
  const handle = await open(temp, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(payload)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function readLock(path) {
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('session_root_lock_unsafe_type')
  const parsed = JSON.parse(await readFile(path, 'utf8'))
  if (![1, 2].includes(parsed?.schema) || typeof parsed?.root !== 'string' || !parsed.root) throw new Error('session_root_lock_invalid')
  if (parsed.targets !== undefined && (!Array.isArray(parsed.targets) || parsed.targets.some(item =>
    typeof item?.root !== 'string' || !item.root || typeof item.project !== 'string' || !item.project
  ))) throw new Error('session_root_lock_invalid')
  return parsed
}

export async function prepareHandoff({ fromRoot, targetRoot, sourcePath, incomingName = '', parseHandoff = parseIncomingHandoff }) {
  if (!sourcePath) throw new Error('project_handoff_required')
  const sourceInfo = await lstat(resolve(sourcePath))
  if (sourceInfo.isSymbolicLink() || !sourceInfo.isFile()) throw new Error('project_handoff_unsafe_source')
  const outgoingRoot = await realpath(join(fromRoot, '.cap', 'handoff', 'outgoing'))
  const source = await realpath(resolve(sourcePath))
  if (!isInside(source, outgoingRoot)) throw new Error('project_handoff_source_outside_outgoing')

  const parsed = parseHandoff(join(fromRoot, '.cap'), source, `.cap/handoff/outgoing/${basename(source)}`, {
    expectedTarget: handoffRepositoryIdentity(targetRoot),
  })
  if (parsed.error) throw new Error(`project_handoff_invalid_${parsed.error}`)
  const content = parsed.validatedText
  if (!content) throw new Error('project_handoff_invalid_unreadable_or_oversized')
  if (parsed.sourceRepo !== handoffRepositoryIdentity(fromRoot)) throw new Error('project_handoff_source_repository_mismatch')
  if (parsed.sourceBranch !== gitValue(fromRoot, ['branch', '--show-current'])) throw new Error('project_handoff_source_branch_mismatch')
  if (parsed.sourceCommit !== gitValue(fromRoot, ['rev-parse', 'HEAD']).toLowerCase()) throw new Error('project_handoff_source_commit_mismatch')
  const name = incomingName || basename(source)
  if (!/^[a-zA-Z0-9._-]+\.md$/.test(name) || name === '.' || name === '..') throw new Error('project_handoff_invalid_name')

  const incomingRoot = join(targetRoot, '.cap', 'handoff', 'incoming')
  await mkdir(incomingRoot, { recursive: true, mode: 0o700 })
  const canonicalIncoming = await realpath(incomingRoot)
  if (comparablePath(canonicalIncoming) !== comparablePath(incomingRoot) || !isInside(canonicalIncoming, targetRoot)) throw new Error('project_handoff_target_escape')
  const destination = join(canonicalIncoming, name)
  const existing = await lstat(destination).catch(error => error?.code === 'ENOENT' ? null : Promise.reject(error))
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) throw new Error('project_handoff_unsafe_destination')
    if (await readFile(destination, 'utf8') !== content) throw new Error('project_handoff_destination_conflict')
    return { source, destination, hash: createHash('sha256').update(content).digest('hex'), temporary: '', commit: async () => {}, cleanup: async () => {} }
  }

  const temporary = join(canonicalIncoming, `.${process.pid}.${randomUUID()}.handoff.tmp`)
  const handle = await open(temporary, 'wx', 0o600)
  let publishedIdentity
  const hash = createHash('sha256').update(content).digest('hex')
  try {
    await handle.writeFile(content)
    await handle.sync()
    publishedIdentity = await handle.stat()
  } finally {
    await handle.close()
  }
  return {
    source,
    destination,
    hash,
    temporary,
    commit: async () => {
      try {
        await link(temporary, destination)
      } catch (error) {
        if (error?.code === 'EEXIST') throw new Error('project_handoff_destination_conflict')
        throw error
      }
    },
    rollback: async () => {
      // Keep the temporary hardlink until cleanup so the original inode cannot
      // be recycled while deciding whether this transaction still owns the file.
      const current = await lstat(destination).catch(error => error?.code === 'ENOENT' ? null : Promise.reject(error))
      if (!current?.isFile() || current.dev !== publishedIdentity.dev || current.ino !== publishedIdentity.ino) return
      if (createHash('sha256').update(await readFile(destination)).digest('hex') !== hash) return
      const latest = await lstat(destination)
      if (latest.dev === publishedIdentity.dev && latest.ino === publishedIdentity.ino) await rm(destination, { force: true })
    },
    cleanup: async () => rm(temporary, { force: true }).catch(() => {}),
  }
}

function sessionRoots(lock) {
  return [lock, ...(lock.targets || [])]
}

function registered(lock, root) {
  return sessionRoots(lock).find(item => comparablePath(item.root) === comparablePath(root))
}

function recordedProject(item) {
  return /^(local|remote):/.test(item?.project) ? item.project : ''
}

function canBindFirstRemote(item, project) {
  return recordedProject(item).startsWith('local:') && project.startsWith('remote:')
}

// Share the exclusive handoff guard. Re-read after acquiring it so parallel
// status calls never overwrite each other's registrations.
async function registerProject(lockPath, currentRoot, project) {
  const guard = `${lockPath}.switch`
  let handle
  for (let attempt = 0; !handle; attempt++) {
    try {
      handle = await open(guard, 'wx', 0o600)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      if (attempt >= 40) throw new Error('session_root_switch_in_progress')
      await delay(25)
    }
  }
  try {
    const lock = await readLock(lockPath)
    const prior = registered(lock, currentRoot)
    if (prior && !canBindFirstRemote(prior, project)) return lock
    for (const item of sessionRoots(lock)) {
      if (item === prior) continue
      // A normal registration remains usable even if an older checkout was
      // removed. Only pre-normalization locks need a lookup in the old tree.
      const known = recordedProject(item)
      if (known === project) return lock
      if (!known) {
        const gitDir = await lstat(join(item.root, '.git')).catch(error => {
          if (error.code !== 'ENOENT') throw error
          return null
        })
        if (!gitDir) return lock
        item.project = await projectIdentity(item.root)
        if (item.project === project) return lock
      }
    }
    if (prior) prior.project = project
    else lock.targets = [...(lock.targets || []), { root: currentRoot, project }]
    await replaceLock(lockPath, lock)
    return lock
  } finally {
    await handle.close().catch(() => {})
    await rm(guard, { force: true }).catch(() => {})
  }
}

export async function inspectSessionRoot({ repoRoot = '.', environment = {}, registryRoot = '', capture = true, requireExisting = false, register = false } = {}) {
  const currentRoot = await canonicalGitRoot(repoRoot)
  const identity = sessionIdentity(environment)
  if (!identity) {
    return { enforced: false, blocked: false, code: '', reason: 'session_identity_unavailable', currentRoot }
  }

  const registry = await ensureSafeRegistry(resolve(registryRoot || defaultRegistryRoot(environment)))
  const identityHash = createHash('sha256').update(`${identity.kind}:${identity.value}`).digest('hex')
  const lockPath = join(registry, `${identityHash}.json`)
  const project = await projectIdentity(currentRoot)
  let created = false
  try {
    await lstat(lockPath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
    if (!capture) {
      return {
        enforced: true,
        blocked: requireExisting,
        code: requireExisting ? 'session_root_uninitialized' : '',
        reason: 'session_root_uninitialized',
        currentRoot,
      }
    }
    created = await writeLockOnce(lockPath, { schema: 2, kind: identity.kind, root: currentRoot, project })
  }

  let lock = await readLock(lockPath)
  const prior = registered(lock, currentRoot)
  if (capture && register && (!prior || canBindFirstRemote(prior, project))) {
    lock = await registerProject(lockPath, currentRoot, project)
  }
  const binding = registered(lock, currentRoot)
  const drift = Boolean(recordedProject(binding) && binding.project !== project)
  const duplicate = sessionRoots(lock).find(item => item !== binding && item.project === project)
  const expectedRoot = duplicate?.root || binding?.root || lock.root
  const blocked = !binding || drift || Boolean(duplicate)
  return {
    enforced: true,
    blocked,
    code: blocked ? 'session_root_mismatch' : '',
    reason: drift ? '工作目录的项目身份已变更，请核对当前副本' : blocked ? '当前工作目录未登记，或同一项目存在多个工作目录' : 'session_root_verified',
    expectedRoot,
    currentRoot,
    created,
  }
}

/**
 * Legacy explicit switch / formal handoff. A successful switch replaces
 * the whole registration set. Ordinary work uses cap-status instead.
 */
export async function switchSessionRoot({ fromRepoRoot = '.', targetRepoRoot, handoffSourcePath = '', handoffIncomingName = '', quick = false, environment = {}, registryRoot = '' } = {}) {
  if (!targetRepoRoot) throw new Error('targetRepoRoot is required')
  const fromRoot = await canonicalGitRoot(fromRepoRoot)
  const targetRoot = await canonicalGitRoot(targetRepoRoot)
  const identity = sessionIdentity(environment)
  if (!identity) throw new Error('session_identity_unavailable')
  const registry = await ensureSafeRegistry(resolve(registryRoot || defaultRegistryRoot(environment)))
  const identityHash = createHash('sha256').update(`${identity.kind}:${identity.value}`).digest('hex')
  const lockPath = join(registry, `${identityHash}.json`)
  const switchLockPath = `${lockPath}.switch`
  let switchHandle
  let handoff = null
  let handoffCommitted = false
  try {
    switchHandle = await open(switchLockPath, 'wx', 0o600)
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Error('session_root_switch_in_progress')
    throw error
  }
  try {
    const previousLock = await readLock(lockPath).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (previousLock && !quick && !registered(previousLock, fromRoot)) {
      throw new Error(`session_root_mismatch: expected ${previousLock.root}, received ${fromRoot}`)
    }
    if (fromRoot === targetRoot) {
      if (quick) {
        const targetProject = await projectIdentity(targetRoot)
        return { switched: false, quick: true, previousRoot: fromRoot, currentRoot: targetRoot, sourceProject: targetProject, targetProject }
      }
      throw new Error('session_root_same_project')
    }

    // Persisted locks may use a prior identity format. Recompute both sides
    // from current repositories instead of comparing across identity versions.
    const sourceProject = await projectIdentity(fromRoot)
    const targetProject = await projectIdentity(targetRoot)
    if (!quick) {
      if (sourceProject === targetProject) throw new Error('session_root_same_project')
      handoff = await prepareHandoff({ fromRoot, targetRoot, sourcePath: handoffSourcePath, incomingName: handoffIncomingName })
      await handoff.commit()
      handoffCommitted = Boolean(handoff.temporary)
    }
    const nextLockPayload = {
      schema: 2,
      kind: identity.kind,
      root: targetRoot,
      project: targetProject,
      switchedFrom: fromRoot,
      switchedAt: new Date().toISOString(),
      ...(quick ? { quickSwitch: true } : {}),
    }
    if (previousLock) {
      await replaceLock(lockPath, nextLockPayload)
    } else if (!await writeLockOnce(lockPath, nextLockPayload)) {
      throw new Error('session_root_registration_changed')
    }
    return {
      switched: true,
      quick: Boolean(quick),
      previousRoot: fromRoot,
      currentRoot: targetRoot,
      sourceProject,
      targetProject,
      ...(handoff ? { handoff: { source: handoff.source, destination: handoff.destination, sha256: handoff.hash } } : {}),
    }
  } catch (error) {
    if (handoffCommitted) await handoff?.rollback().catch(() => {})
    throw error
  } finally {
    await handoff?.cleanup().catch(() => {})
    await switchHandle.close().catch(() => {})
    await rm(switchLockPath, { force: true }).catch(() => {})
  }
}

function render(result) {
  if (!result.enforced) return 'cap-session-root: SKIP — 当前宿主没有稳定会话 ID，沿用仓库 STATE 边界守卫'
  if (result.blocked) {
    if (result.code === 'session_root_uninitialized') return 'cap-session-root: BLOCKED — 本会话尚未登记工作目录，请先由 Agent 在任务目标运行 cap-status'
    return `cap-session-root: BLOCKED — 目录 ${result.currentRoot} 未登记，请先核对任务目标并运行 cap-status`
  }
  return `cap-session-root: PASS — ${result.currentRoot}`
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const argv = process.argv.slice(2)
  const [command = 'capture', repoRoot = '.', targetRepoRoot = ''] = argv
  const option = name => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] || '' : '' }
  if (!['capture', 'verify', 'switch'].includes(command)) throw new Error(`unknown command: ${command}`)
  if (command === 'switch') {
    const quick = argv.includes('--quick')
    const result = await switchSessionRoot({ fromRepoRoot: repoRoot, targetRepoRoot, handoffSourcePath: option('--handoff'), handoffIncomingName: option('--incoming-name'), quick, environment: process.env })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exit(0)
  }
  const result = await inspectSessionRoot({
    repoRoot,
    environment: process.env,
    capture: command === 'capture',
    requireExisting: command === 'verify',
  })
  process.stdout.write(`${render(result)}\n`)
  if (result.blocked) process.exitCode = 2
}
