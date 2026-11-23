#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { link, lstat, mkdir, open, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { readJson } from '../runtime/ontology/json.mjs'

function git(repo, args, encoding = 'utf8') {
  return execFileSync('git', ['-C', repo, ...args], { encoding, stdio: ['ignore', 'pipe', 'ignore'] })
}

function safeSegment(value = '') {
  const safe = String(value).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!safe) throw new Error('task_id_invalid')
  return safe
}

function comparablePath(value = '') {
  const normalized = String(value).replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

async function canonicalRepo(candidate = '.') {
  return realpath(String(git(resolve(candidate), ['rev-parse', '--show-toplevel'])).trim())
}

function parseStatus(raw = Buffer.alloc(0)) {
  const fields = raw.toString('utf8').split('\0')
  const rows = []
  for (let index = 0; index < fields.length; index += 1) {
    const row = fields[index]
    if (!row) continue
    let match = row.match(/^1 (\S+) \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s)
    if (match) rows.push({ status: match[1], path: match[2] })
    else if ((match = row.match(/^2 (\S+) \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s))) {
      rows.push({ status: match[1], path: match[2] })
      index += 1 // porcelain v2 emits the rename source as the next NUL field
    } else if ((match = row.match(/^\? (.*)$/s))) rows.push({ status: '??', path: match[1] })
  }
  return rows
    .filter(item => item.path && item.path !== '.cap' && !item.path.startsWith('.cap/'))
    .sort((left, right) => left.path.localeCompare(right.path))
}

export async function inspectDirtyPaths(repoCandidate = '.') {
  const repo = await canonicalRepo(repoCandidate)
  const raw = git(repo, ['status', '--porcelain=v2', '-z', '--untracked-files=all'], 'buffer')
  return { repo, paths: parseStatus(raw) }
}

async function safeBaselineRoot(repo) {
  const capRoot = join(repo, '.cap')
  const localState = join(capRoot, 'local-state')
  const baselineRoot = join(localState, 'task-baselines')
  for (const path of [capRoot, localState, baselineRoot]) {
    await mkdir(path, { recursive: true, mode: 0o700 })
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('task_baseline_unsafe_directory')
  }
  const canonical = await realpath(baselineRoot)
  if (comparablePath(canonical) !== comparablePath(baselineRoot)) throw new Error('task_baseline_path_escape')
  return baselineRoot
}

async function readBaselineJson(repo, path) {
  const relative = path.slice(`${repo}/`.length).replace(/\\/g, '/')
  const parts = relative.split('/')
  let current = repo
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    const info = await lstat(current)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('task_baseline_unsafe_directory')
  }
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('task_baseline_invalid')
  return readJson(path)
}

export async function captureTaskBaseline(repoCandidate = '.', taskId = '') {
  const repo = await canonicalRepo(repoCandidate)
  const baselineRoot = await safeBaselineRoot(repo)
  const path = join(baselineRoot, `${safeSegment(taskId)}.json`)
  const existing = await readBaselineJson(repo, path).catch(error => error?.code === 'ENOENT' ? null : Promise.reject(error))
  if (existing) {
    if (existing.schema === 2) {
      const checked = await readTaskBaseline(repo, taskId)
      return { path, payload: checked.baseline, created: false }
    }
    if (existing.schema !== 1 || existing.taskId !== taskId || comparablePath(existing.repo) !== comparablePath(repo) || !Array.isArray(existing.dirtyPaths)
      || Object.hasOwn(existing, 'migration') || Object.hasOwn(existing, 'ownershipStatus') || Object.hasOwn(existing, 'baseCommit')) {
      throw new Error('task_baseline_invalid')
    }
    return { path, payload: existing, created: false }
  }
  const { paths } = await inspectDirtyPaths(repo)
  const payload = {
    schema: 1,
    taskId,
    repo,
    branch: String(git(repo, ['branch', '--show-current'])).trim(),
    head: (() => { try { return String(git(repo, ['rev-parse', '--verify', 'HEAD'])).trim() } catch { return 'working-tree' } })(),
    capturedAt: new Date().toISOString(),
    dirtyPaths: paths,
  }
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  const handle = await open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`)
    await handle.sync()
  } finally {
    await handle.close()
  }
  let created = false
  try {
    await link(temporary, path)
    created = true
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
  if (!created) {
    const concurrent = await readBaselineJson(repo, path)
    if (concurrent.schema !== 1 || concurrent.taskId !== taskId || comparablePath(concurrent.repo) !== comparablePath(repo) || !Array.isArray(concurrent.dirtyPaths)) {
      throw new Error('task_baseline_invalid')
    }
    return { path, payload: concurrent, created: false }
  }
  return { path, payload, created: true }
}

function canonicalTaskProjection(payload, taskId, repositoryId) {
  const task = payload?.data?.task || payload?.data || payload?.task || payload
  const contract = task?.taskContract || task?.task_contract || {}
  const id = task?.id || task?.taskId || task?.task_id
  const repoId = task?.repositoryId || task?.repository_id || contract?.repositoryId || contract?.repository_id
  const baseCommit = task?.baseCommit || task?.base_commit || contract?.baseCommit || contract?.base_commit
  const contractBase = contract?.baseCommit || contract?.base_commit || baseCommit
  const branch = task?.branch || contract?.branch
  const repoUrl = task?.repoUrl || task?.repositoryUrl || contract?.repoUrl
  const createdAt = task?.createdAt || task?.created_at
  if (Number(payload?.code ?? 0) !== 0 || id !== taskId || repoId !== repositoryId
      || !/^[a-f0-9]{40}$/.test(baseCommit || '') || contractBase !== baseCommit
      || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/.test(branch || '')
      || !normalizeRemote(repoUrl) || !validDate(createdAt)) throw new Error('legacy_baseline_canonical_task_invalid')
  return { taskId: id, repositoryId: repoId, repoUrl, branch, baseCommit, createdAt }
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value))
}

function normalizeRemote(value = '') {
  const raw = String(value).trim()
  let url = raw
  const scp = raw.match(/^(?:[^@/]+@)?([^:]+):(.+)$/)
  if (scp && !raw.includes('://') && !/^[a-zA-Z]:\\/.test(raw)) url = `ssh://${scp[1]}/${scp[2]}`
  try {
    const parsed = new URL(url)
    if (!['ssh:', 'https:', 'http:', 'git:'].includes(parsed.protocol)) return ''
    if (parsed.search || parsed.hash || parsed.password || (['https:', 'http:'].includes(parsed.protocol) && parsed.username)) return ''
    return `${parsed.hostname.toLowerCase()}${parsed.port ? ':' + parsed.port : ''}/${parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')}`
  } catch { return '' }
}

function validMigratedBaseline(baseline, repo, taskId) {
  return baseline?.schema === 2 && baseline.taskId === taskId
    && comparablePath(baseline.repo) === comparablePath(repo)
    && /^[a-f0-9]{40}$/.test(baseline.head || '') && baseline.baseCommit === baseline.head
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/.test(baseline.repositoryId || '')
    && typeof baseline.branch === 'string' && validDate(baseline.createdAt) && validDate(baseline.migratedAt)
    && baseline.ownershipStatus === 'unknown' && baseline.dirtyPaths === null
    && baseline.migration?.kind === 'canonical-task-api/v1'
    && typeof baseline.migration?.serverUrl === 'string' && baseline.migration.serverUrl
    && /^server-task:[A-Za-z0-9._:-]{1,200}$/.test(baseline.migration?.evidenceRef || '')
    && /^[a-f0-9]{64}$/.test(baseline.migration?.evidenceSha256 || '')
    && typeof baseline.migration?.evidencePath === 'string'
}

async function platformCredentials({ serverUrl = '', userKey = '' } = {}) {
  let configText = ''
  if (!serverUrl || !userKey) configText = await readFile(join(process.env.HOME || '', '.config', 'capital-agent', 'env'), 'utf8').catch(() => '')
  return {
    serverUrl: serverUrl || process.env.CAPITAL_AGENT_SERVER_URL || configText.match(/^CAPITAL_AGENT_SERVER_URL=(.*)$/m)?.[1]?.trim() || '',
    userKey: userKey || process.env.CAPITAL_AGENT_USER_KEY || configText.match(/^CAPITAL_AGENT_USER_KEY=(.*)$/m)?.[1]?.trim() || '',
  }
}

export async function verifyLegacyTaskBaseline(repo, baseline, taskId, { serverUrl = '', userKey = '', fetchImpl = fetch } = {}) {
  if (!validMigratedBaseline(baseline, repo, taskId)) throw new Error('task_baseline_invalid')
  if (String(git(repo, ['branch', '--show-current'])).trim() !== baseline.branch) throw new Error('task_baseline_branch_mismatch')
  try { git(repo, ['cat-file', '-e', `${baseline.baseCommit}^{commit}`]) }
  catch { throw new Error('task_baseline_base_commit_missing') }
  try { git(repo, ['merge-base', '--is-ancestor', baseline.baseCommit, 'HEAD']) }
  catch { throw new Error('task_baseline_base_not_ancestor') }
  const origin = String(git(repo, ['remote', 'get-url', 'origin'])).trim()
  if (!origin || normalizeRemote(origin) !== normalizeRemote(baseline.repoUrl)) throw new Error('task_baseline_repository_mismatch')
  const configured = await platformCredentials({ serverUrl, userKey })
  if (!configured.serverUrl || !configured.userKey || configured.serverUrl.replace(/\/+$/, '') !== baseline.migration.serverUrl) throw new Error('task_baseline_canonical_verification_unavailable')
  const response = await fetchImpl(`${configured.serverUrl.replace(/\/+$/, '')}/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'GET', headers: { Accept: 'application/json', 'x-user-key': configured.userKey }, redirect: 'error', signal: AbortSignal.timeout(15000),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error('task_baseline_canonical_verification_unavailable')
  const canonical = canonicalTaskProjection(payload, taskId, baseline.repositoryId)
  if (canonical.baseCommit !== baseline.baseCommit || canonical.branch !== baseline.branch
      || canonical.createdAt !== baseline.createdAt || normalizeRemote(canonical.repoUrl) !== normalizeRemote(origin)) {
    throw new Error('task_baseline_canonical_evidence_mismatch')
  }
  return canonical
}

export async function readTaskBaseline(repoCandidate = '.', taskId = '', options = {}) {
  const repo = await canonicalRepo(repoCandidate)
  const path = join(repo, '.cap', 'local-state', 'task-baselines', `${safeSegment(taskId)}.json`)
  const baseline = await readBaselineJson(repo, path).catch(error => {
    if (error?.code === 'ENOENT') return null
    throw error
  })
  if (!baseline) return { repo, path, baseline: null, ownershipStatus: 'missing' }
  if (baseline.schema === 1) {
    if (baseline.taskId !== taskId || comparablePath(baseline.repo) !== comparablePath(repo) || !Array.isArray(baseline.dirtyPaths)
      || Object.hasOwn(baseline, 'migration') || Object.hasOwn(baseline, 'ownershipStatus') || Object.hasOwn(baseline, 'baseCommit')) throw new Error('task_baseline_invalid')
    return { repo, path, baseline, ownershipStatus: 'verified' }
  }
  if (!validMigratedBaseline(baseline, repo, taskId)) throw new Error('task_baseline_invalid')
  await verifyLegacyTaskBaseline(repo, baseline, taskId, options)
  const expectedEvidencePath = `.cap/local-state/task-baselines/evidence/${safeSegment(taskId)}-${baseline.migration.evidenceSha256}.json`
  if (baseline.migration.evidencePath !== expectedEvidencePath) throw new Error('task_baseline_migration_evidence_invalid')
  const evidenceRoot = join(repo, '.cap', 'local-state', 'task-baselines', 'evidence')
  const evidenceInfo = await lstat(evidenceRoot)
  if (evidenceInfo.isSymbolicLink() || !evidenceInfo.isDirectory() || comparablePath(await realpath(evidenceRoot)) !== comparablePath(evidenceRoot)) throw new Error('task_baseline_migration_evidence_invalid')
  const evidencePath = join(repo, expectedEvidencePath)
  const evidenceStat = await lstat(evidencePath)
  if (evidenceStat.isSymbolicLink() || !evidenceStat.isFile()) throw new Error('task_baseline_migration_evidence_invalid')
  const evidenceText = await readFile(evidencePath, 'utf8')
  if (createHash('sha256').update(evidenceText).digest('hex') !== baseline.migration.evidenceSha256) throw new Error('task_baseline_migration_evidence_invalid')
  let evidence
  try { evidence = JSON.parse(evidenceText) } catch { throw new Error('task_baseline_migration_evidence_invalid') }
  if (evidence.schema !== 'canonical-task-evidence/v1' || evidence.source !== 'authenticated-server-api'
      || evidence.taskId !== taskId || evidence.repositoryId !== baseline.repositoryId
      || evidence.repoUrl !== baseline.repoUrl || evidence.branch !== baseline.branch
      || evidence.baseCommit !== baseline.baseCommit || evidence.createdAt !== baseline.createdAt
      || evidence.evidenceRef !== baseline.migration.evidenceRef) throw new Error('task_baseline_migration_evidence_invalid')
  return { repo, path, baseline, ownershipStatus: 'unknown' }
}

// Fetch canonical Task data through the authenticated platform client path. The
// caller never supplies a baseCommit or claims dirtyPaths; this compatibility
// migration deliberately writes ownership unknown because canonical Tasks do
// not retain the original pre-existing dirty-path inventory.
export async function migrateLegacyTaskBaseline(repoCandidate = '.', taskId = '', {
  repositoryId = '', serverUrl = '', userKey = '', fetchImpl = fetch,
} = {}) {
  const repo = await canonicalRepo(repoCandidate)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(taskId) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/.test(repositoryId)
      || !serverUrl || !userKey) throw new Error('legacy_baseline_arguments_invalid')
  const root = await safeBaselineRoot(repo)
  const baselinePath = join(root, `${safeSegment(taskId)}.json`)
  if (await readFile(baselinePath, 'utf8').then(() => true).catch(error => {
    if (error?.code === 'ENOENT') return false
    throw error
  })) throw new Error('task_baseline_already_exists')

  const origin = String(git(repo, ['remote', 'get-url', 'origin'])).trim()
  if (!origin || !normalizeRemote(origin)) throw new Error('legacy_baseline_origin_invalid')
  const response = await fetchImpl(`${String(serverUrl).replace(/\/+$/, '')}/api/tasks/${encodeURIComponent(taskId)}`, {
    method: 'GET', headers: { Accept: 'application/json', 'x-user-key': userKey }, redirect: 'error', signal: AbortSignal.timeout(15000),
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(`legacy_baseline_canonical_read_failed_http_${response.status}`)
  const task = canonicalTaskProjection(body, taskId, repositoryId)
  if (normalizeRemote(task.repoUrl) !== normalizeRemote(origin)) throw new Error('legacy_baseline_repository_mismatch')
  if (task.branch !== String(git(repo, ['branch', '--show-current'])).trim()) throw new Error('legacy_baseline_branch_mismatch')
  try { git(repo, ['cat-file', '-e', `${task.baseCommit}^{commit}`]) } catch { throw new Error('legacy_baseline_base_commit_missing') }
  try { git(repo, ['merge-base', '--is-ancestor', task.baseCommit, 'HEAD']) } catch { throw new Error('legacy_baseline_base_not_ancestor') }

  const now = new Date().toISOString()
  const canonicalEvidence = {
    schema: 'canonical-task-evidence/v1', source: 'authenticated-server-api',
    fetchedAt: now, serverUrl: String(serverUrl).replace(/\/+$/, ''), ...task, repoUrl: origin, evidenceRef: `server-task:${taskId}`,
  }
  const evidenceText = `${JSON.stringify(canonicalEvidence, null, 2)}\n`
  const evidenceSha256 = createHash('sha256').update(evidenceText).digest('hex')
  const evidenceRoot = join(root, 'evidence')
  await mkdir(evidenceRoot, { recursive: true, mode: 0o700 })
  const evidenceInfo = await lstat(evidenceRoot)
  if (evidenceInfo.isSymbolicLink() || !evidenceInfo.isDirectory() || comparablePath(await realpath(evidenceRoot)) !== comparablePath(evidenceRoot)) throw new Error('task_baseline_unsafe_directory')
  const evidencePath = `.cap/local-state/task-baselines/evidence/${safeSegment(taskId)}-${evidenceSha256}.json`
  const evidenceTemp = join(evidenceRoot, `.${process.pid}.${randomUUID()}.tmp`)
  await writeFile(evidenceTemp, evidenceText, { flag: 'wx', mode: 0o600 })
  try { await link(evidenceTemp, join(repo, evidencePath)) }
  catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const old = await readFile(join(repo, evidencePath), 'utf8')
    if (old !== evidenceText) throw new Error('legacy_baseline_evidence_collision')
  } finally { await rm(evidenceTemp, { force: true }).catch(() => {}) }

  const payload = {
    schema: 2, taskId, repo, repositoryId, repoUrl: origin, branch: task.branch,
    head: task.baseCommit, baseCommit: task.baseCommit, createdAt: task.createdAt,
    migratedAt: now, dirtyPaths: null, ownershipStatus: 'unknown',
    migration: { kind: 'canonical-task-api/v1', serverUrl: String(serverUrl).replace(/\/+$/, ''), evidenceRef: `server-task:${taskId}`, evidenceSha256, evidencePath },
  }
  const temp = `${baselinePath}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  try { await link(temp, baselinePath) }
  catch (error) {
    if (error?.code === 'EEXIST') throw new Error('task_baseline_already_exists')
    throw error
  } finally { await rm(temp, { force: true }).catch(() => {}) }
  return { path: baselinePath, payload, created: true }
}

function normalizePattern(value = '') {
  const pattern = String(value).trim().replace(/\\/g, '/').replace(/^\.\//, '')
  if (!pattern || isAbsolute(pattern) || pattern === '..' || pattern.startsWith('../') || pattern.includes('/../')) return ''
  return pattern
}

function globRegex(pattern = '') {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*' && pattern[index + 1] === '*' && pattern[index + 2] === '/') { source += '(?:.*/)?'; index += 2 }
    else if (char === '*' && pattern[index + 1] === '*') { source += '.*'; index += 1 }
    else if (char === '*') source += '[^/]*'
    else if (char === '?') source += '[^/]'
    else source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&')
  }
  return new RegExp(`${source}$`, process.platform === 'win32' ? 'i' : '')
}

export function plannedModifyPatterns(taskContext = '') {
  const body = String(taskContext)
  const start = body.search(/^## Impact surface\s*$/m)
  if (start < 0) throw new Error('task_context_impact_surface_missing')
  const tail = body.slice(start).replace(/^## Impact surface\s*\r?\n?/, '')
  const next = tail.search(/^## /m)
  const section = next >= 0 ? tail.slice(0, next) : tail
  const raw = []
  for (const line of section.split(/\r?\n/).filter(line => /^- (?:modify|create|delete):/.test(line))) {
    const value = line.replace(/^- (?:modify|create|delete):\s*/, '').split(/\s+[—–]\s+/)[0]
    if (!/^`[^`]+`(?:\s*,\s*`[^`]+`)*$/.test(value)) throw new Error('task_context_modify_pattern_invalid')
    raw.push(...[...value.matchAll(/`([^`]+)`/g)].map(match => match[1]))
  }
  const normalized = raw.map(normalizePattern)
  if (normalized.some((pattern, index) => !pattern && raw[index])) throw new Error('task_context_modify_pattern_invalid')
  return normalized.filter(Boolean)
}

export const baselineDigest = baseline => createHash('sha256').update(JSON.stringify(baseline)).digest('hex')

// This declaration indexes existing human authority; it is not an authorization signature.
function adoptedPaths(context, baseline, overlap) {
  const section = String(context).split(/^## Dirty ownership\s*$/m)[1]?.split(/^## /m)[0] || ''
  if (!section.trim()) return []
  const field = key => section.match(new RegExp(`^- ${key}: *([^\\n\\r]+)`, 'm'))?.[1]?.trim()
  if (field('task-id') !== baseline.taskId || field('baseline-digest') !== baselineDigest(baseline) || !/^user-message:\S+$/.test(field('authority') || '')) throw new Error('task_context_dirty_adoption_invalid')
  const paths = [...section.matchAll(/^- adopted: `([^`]+)`\s*$/gm)].map(match => match[1])
  if (!paths.length || paths.some(path => normalizePattern(path) !== path || !baseline.dirtyPaths.some(item => item.path === path))) throw new Error('task_context_dirty_adoption_invalid')
  return overlap.filter(path => paths.includes(path))
}

export async function inspectPreexistingDirtyOverlap(repoCandidate = '.', taskId = '', taskContext = '', options = {}) {
  const patterns = plannedModifyPatterns(taskContext)
  const { repo, path: baselinePath, baseline, ownershipStatus } = await readTaskBaseline(repoCandidate, taskId, options)
  if (!baseline) return { checked: false, ownershipVerified: false, ownershipStatus, baselinePath, overlap: [], patterns: [] }
  if (ownershipStatus === 'unknown') {
    try {
      const { inspectCurrentScope } = await import('./cap-baseline-adoption.mjs')
      const adoption = await inspectCurrentScope(repoCandidate, options)
      if (adoption.adopted) return {
        checked: true, ownershipVerified: true, ownershipStatus: 'current-adopted', historicalOwnershipStatus: 'unknown',
        baselinePath, baselineDigest: baseline.migration.evidenceSha256, adoptionPath: adoption.path, patterns, adopted: [], overlap: [],
      }
    } catch {}
    return { checked: true, ownershipVerified: false, ownershipStatus, baselinePath, baselineDigest: baseline.migration.evidenceSha256, patterns, adopted: [], overlap: null }
  }
  const matchers = patterns.map(globRegex)
  const current = await inspectDirtyPaths(repo)
  const currentDirty = new Set(current.paths.map(item => item.path))
  const overlap = baseline.dirtyPaths
    .map(item => item.path)
    .filter(path => currentDirty.has(path) && matchers.some(matcher => matcher.test(path)))
  const adopted = adoptedPaths(taskContext, baseline, overlap)
  return { checked: true, ownershipVerified: true, ownershipStatus, baselinePath, baselineDigest: baselineDigest(baseline), patterns, adopted, overlap: [...new Set(overlap.filter(path => !adopted.includes(path)))].sort() }
}

export async function removeTaskBaseline(path = '') {
  if (path) await rm(path, { force: true })
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [command = 'inspect', repo = '.', taskId = ''] = process.argv.slice(2)
  if (command === 'capture') {
    const result = await captureTaskBaseline(repo, taskId)
    process.stdout.write(`${JSON.stringify(result)}\n`)
  } else if (command === 'migrate-legacy') {
    const [repositoryId = '', extra] = process.argv.slice(5)
    if (extra !== undefined) throw new Error('legacy_baseline_cli_arguments_invalid')
    const configText = await readFile(join(process.env.HOME || '', '.config', 'capital-agent', 'env'), 'utf8').catch(() => '')
    const userKey = process.env.CAPITAL_AGENT_USER_KEY || configText.match(/^CAPITAL_AGENT_USER_KEY=(.*)$/m)?.[1]?.trim() || ''
    const configuredUrl = process.env.CAPITAL_AGENT_SERVER_URL || configText.match(/^CAPITAL_AGENT_SERVER_URL=(.*)$/m)?.[1]?.trim() || ''
    const result = await migrateLegacyTaskBaseline(repo, taskId, { repositoryId, serverUrl: configuredUrl, userKey })
    process.stdout.write(`${JSON.stringify({ path: result.path, created: result.created, taskId: result.payload.taskId, baseCommit: result.payload.baseCommit, ownershipStatus: result.payload.ownershipStatus, dirtyPaths: null, evidenceRef: result.payload.migration.evidenceRef, evidenceSha256: result.payload.migration.evidenceSha256 })}\n`)
  } else if (command === 'check') {
    const context = await readFile(join(await canonicalRepo(repo), '.cap', 'task-context.md'), 'utf8')
    const result = await inspectPreexistingDirtyOverlap(repo, taskId, context)
    process.stdout.write(`${JSON.stringify(result)}\n`)
    if (result.ownershipVerified !== true || result.overlap?.length) process.exitCode = 2
  } else throw new Error(`unknown command: ${command}`)
}
