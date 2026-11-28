import { appendFile, lstat, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join, relative, resolve, sep } from 'node:path'

const EVENT_SCHEMA_VERSION = '1.0.0'
const CATEGORIES = new Set(['task', 'context', 'tool', 'decision', 'feedback', 'code', 'test', 'knowledge', 'evaluation', 'capability', 'governance'])
const AUTHORITIES = new Set(['source_authoritative', 'source_asserted', 'derived', 'unverified'])
const EVENT_TYPES = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const SECRET_KEYS = /(?:authorization|cookie|password|passwd|token|secret|api[_-]?key|credential|private[_-]?key)/i
const SECRET_VALUES = /(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,})/gi
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const text = (value, max = 3000) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : ''
const iso = value => {
  const date = value ? new Date(value) : new Date()
  if (!Number.isFinite(date.getTime())) throw new Error('trajectory_event_time_invalid')
  return date.toISOString()
}
const safePath = (root, candidate) => {
  const relativePath = relative(root, candidate)
  return relativePath !== '' && !relativePath.startsWith('..') && !relativePath.startsWith(sep) && !relativePath.split(sep).includes('..')
}

function redact(value, key = '') {
  if (SECRET_KEYS.test(key)) return '[REDACTED]'
  if (typeof value === 'string') return value.replace(SECRET_VALUES, '[REDACTED]').slice(0, 4000)
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redact(item))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 100).map(([name, item]) => [name, redact(item, name)]))
  return value
}

function required(value, code) {
  if (!text(value)) throw new Error(code)
  return text(value)
}

export function createTrajectoryEvent(input = {}) {
  const eventType = required(input.eventType, 'trajectory_event_type_required')
  if (!EVENT_TYPES.test(eventType)) throw new Error('trajectory_event_type_invalid')
  const eventCategory = required(input.eventCategory, 'trajectory_event_category_required')
  if (!CATEGORIES.has(eventCategory)) throw new Error('trajectory_event_category_invalid')
  const identity = input.identity || {}
  const source = input.source || {}
  const scope = input.scope || {}
  const correlation = input.correlation || {}
  const actor = input.actor || { type: 'system', id: 'capital-agent-skills' }
  const nativeId = required(source.nativeEventId || input.nativeEventId, 'trajectory_event_native_id_required')
  const tenantId = required(scope.tenantId || scope.tenant_id, 'trajectory_event_tenant_required')
  if (!['human', 'agent', 'system', 'service'].includes(actor.type) || !text(actor.id)) throw new Error('trajectory_event_actor_invalid')
  const occurredAt = iso(input.occurredAt)
  const eventIdentity = {
    eventType,
    nativeId,
    taskId: text(correlation.taskId || correlation.task_id),
    sessionId: text(correlation.sessionId || correlation.session_id),
    traceId: text(correlation.traceId || correlation.trace_id),
    commit: text(identity.commit),
    branch: text(identity.branch),
  }
  // Event identity must be stable across retries and concurrent writers. The
  // occurrence time is evidence metadata, not identity; including it made
  // one native event produce duplicate JSONL rows on fast runners.
  const eventId = text(input.eventId) || `skills_${digest(eventIdentity).slice(0, 32)}`
  const evidenceRefs = (input.evidenceRefs || []).map(ref => {
    const authority = text(ref?.authority)
    if (!text(ref?.kind) || !text(ref?.uri) || !AUTHORITIES.has(authority)) throw new Error('trajectory_event_evidence_invalid')
    return redact({ ...ref, authority })
  })
  if (!evidenceRefs.length) throw new Error('trajectory_event_evidence_required')
  const cleanCorrelation = redact({
    ...(text(correlation.taskId || correlation.task_id) ? { task_id: text(correlation.taskId || correlation.task_id) } : {}),
    ...(text(correlation.sessionId || correlation.session_id) ? { session_id: text(correlation.sessionId || correlation.session_id) } : {}),
    ...(text(correlation.traceId || correlation.trace_id) ? { trace_id: text(correlation.traceId || correlation.trace_id) } : {}),
    ...(text(correlation.parentEventId || correlation.parent_event_id) ? { parent_event_id: text(correlation.parentEventId || correlation.parent_event_id) } : {}),
  })
  if (!Object.keys(cleanCorrelation).length) throw new Error('trajectory_event_correlation_required')
  const event = {
    schema_version: EVENT_SCHEMA_VERSION,
    event_id: eventId,
    event_type: eventType,
    event_category: eventCategory,
    occurred_at: occurredAt,
    recorded_at: iso(input.recordedAt),
    source: redact({
      system: required(source.system || 'capital-agent-skills', 'trajectory_event_source_system_required'),
      instance_id: required(source.instanceId || identity.sessionId || 'local-skills', 'trajectory_event_source_instance_required'),
      adapter: required(source.adapter || 'skills-execution', 'trajectory_event_source_adapter_required'),
      adapter_version: required(source.adapterVersion || '1.0.0', 'trajectory_event_source_version_required'),
      native_event_id: nativeId,
      ...(text(identity.commit) ? { commit: text(identity.commit) } : {}),
      ...(text(identity.branch) ? { branch: text(identity.branch) } : {}),
    }),
    scope: redact({ tenant_id: tenantId, domain_id: text(scope.domainId || scope.domain_id), project_id: text(scope.projectId || scope.project_id), repository_id: text(scope.repositoryId || scope.repository_id), environment: text(scope.environment), data_classification: text(scope.dataClassification || scope.data_classification || 'internal') }),
    correlation: cleanCorrelation,
    actor: redact({ type: actor.type, id: actor.id }),
    payload: redact(input.payload || {}),
    evidence_refs: evidenceRefs,
    privacy: { classification: text(scope.dataClassification || scope.data_classification || 'internal'), contains_sensitive_data: false, redaction_applied: true, retention_class: 'standard' },
  }
  return event
}

export async function appendTrajectoryEvent(repoPath, input) {
  const repo = await realpath(resolve(repoPath))
  const cap = join(repo, '.cap')
  const capInfo = await lstat(cap).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })())
  if (capInfo?.isSymbolicLink() || (capInfo && !capInfo.isDirectory())) throw new Error('trajectory_event_parent_invalid')
  if (!capInfo) await mkdir(cap, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const capCheck = await lstat(cap)
  if (capCheck.isSymbolicLink() || !capCheck.isDirectory()) throw new Error('trajectory_event_parent_invalid')
  const directory = join(cap, 'trajectory')
  const trajectoryInfo = await lstat(directory).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })())
  if (trajectoryInfo?.isSymbolicLink() || (trajectoryInfo && !trajectoryInfo.isDirectory())) throw new Error('trajectory_event_directory_invalid')
  if (!trajectoryInfo) await mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('trajectory_event_directory_invalid')
  const path = join(directory, 'events.jsonl')
  const event = createTrajectoryEvent(input)
  if (!safePath(repo, path)) throw new Error('trajectory_event_path_escape')
  const lock = join(directory, '.events.lock')
  let acquired = false
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await mkdir(lock, { mode: 0o700 })
      await writeFile(join(lock, 'owner.json'), JSON.stringify({ id: randomUUID(), pid: process.pid, created_at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
      acquired = true
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const lockInfo = await lstat(lock).catch(() => null)
      if (!lockInfo || lockInfo.isSymbolicLink() || !lockInfo.isDirectory()) throw new Error('trajectory_event_lock_invalid')
      await new Promise(resolveWait => setTimeout(resolveWait, 5))
    }
  }
  if (!acquired) throw new Error('trajectory_event_lock_timeout')
  try {
    const current = await lstat(path).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })())
    if (current?.isSymbolicLink() || (current && !current.isFile())) throw new Error('trajectory_event_file_invalid')
    if (current && current.size > 16 * 1024 * 1024) throw new Error('trajectory_event_store_limit')
    if (current) {
      const existing = (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return null } }).find(row => row?.event_id === event.event_id)
      if (existing) return { path: '.cap/trajectory/events.jsonl', event: existing, duplicate: true }
    }
    await appendFile(path, `${JSON.stringify(event)}\n`, { mode: 0o600 })
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
  return { path: '.cap/trajectory/events.jsonl', event }
}
