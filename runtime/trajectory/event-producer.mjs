import { appendFile, lstat, mkdir, realpath, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join, relative, resolve, sep } from 'node:path'
import { pushTrajectoryEventsRemote } from './remote-sink.mjs'

const EVENT_SCHEMA_VERSION = '1.0.0'
const CATEGORIES = new Set(['task', 'context', 'tool', 'decision', 'feedback', 'code', 'test', 'knowledge', 'evaluation', 'capability', 'governance'])
const AUTHORITIES = new Set(['source_authoritative', 'source_asserted', 'derived', 'unverified'])
const CLASSIFICATIONS = new Set(['public', 'internal', 'confidential', 'restricted'])
const EVENT_TYPES = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/
const SHA256_REF = /^sha256:[a-f0-9]{64}$/
const SECRET_KEYS = /(?:authorization|cookie|password|passwd|token|secret|api[_-]?key|credential|private[_-]?key)/i
const FORBIDDEN_CONTENT_KEYS = /(?:raw[_-]?conversation|conversation[_-]?transcript|prompt[_-]?messages|hidden[_-]?reasoning|chain[_-]?of[_-]?thought|reasoning[_-]?trace|internal[_-]?thought|system[_-]?prompt)/i
const SECRET_VALUES = /(?:-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_-]{12,}|github_pat_[A-Za-z0-9_-]{12,}|glpat-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._~+/=-]{8,}|Basic\s+[A-Za-z0-9._~+/=-]{8,})/gi
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^@\s/]+)@/gi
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
  if (SECRET_KEYS.test(key) || FORBIDDEN_CONTENT_KEYS.test(key)) return '[REDACTED]'
  if (typeof value === 'string') {
    return value
      .replace(URL_CREDENTIALS, '$1[REDACTED]@')
      .replace(SECRET_VALUES, '[REDACTED]')
      .slice(0, 4000)
  }
  if (Array.isArray(value)) return value.slice(0, 100).map(item => redact(item))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 100).map(([name, item]) => [name, redact(item, name)]))
  return value
}

function required(value, code) {
  if (!text(value)) throw new Error(code)
  return text(value)
}

export const SIGNAL_EVENT_TYPES = Object.freeze([
  'failure.detected',
  'test.completed',
  'execution.retried',
  'execution.recovered',
  'human.corrected',
])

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
  const classification = text(scope.dataClassification || scope.data_classification || 'internal')
  if (!CLASSIFICATIONS.has(classification)) throw new Error('trajectory_event_classification_invalid')
  if (!['human', 'agent', 'system', 'service'].includes(actor.type) || !text(actor.id)) throw new Error('trajectory_event_actor_invalid')
  const occurredAt = iso(input.occurredAt)
  const commit = text(identity.commit)
  const branch = text(identity.branch)
  const eventIdentity = {
    eventType,
    nativeId,
    taskId: text(correlation.taskId || correlation.task_id),
    sessionId: text(correlation.sessionId || correlation.session_id),
    traceId: text(correlation.traceId || correlation.trace_id),
    commit,
    branch,
  }
  // Event identity must be stable across retries and concurrent writers. The
  // occurrence time is evidence metadata, not identity; including it made
  // one native event produce duplicate JSONL rows on fast runners.
  const eventId = text(input.eventId) || `skills_${digest(eventIdentity).slice(0, 32)}`
  const evidenceRefs = (input.evidenceRefs || []).map(ref => {
    const authority = text(ref?.authority)
    if (!text(ref?.kind) || !text(ref?.uri) || !AUTHORITIES.has(authority)) throw new Error('trajectory_event_evidence_invalid')
    if (ref.digest !== undefined && !SHA256_REF.test(String(ref.digest))) throw new Error('trajectory_event_evidence_digest_invalid')
    return redact({
      kind: text(ref.kind, 80),
      uri: text(ref.uri, 2000),
      authority,
      ...(ref.digest ? { digest: String(ref.digest) } : {}),
      ...(text(ref.source_record_id || ref.sourceRecordId, 200) ? { source_record_id: text(ref.source_record_id || ref.sourceRecordId, 200) } : {}),
      ...(ref.observed_at || ref.observedAt ? { observed_at: iso(ref.observed_at || ref.observedAt) } : {}),
    })
  })
  if (!evidenceRefs.length) throw new Error('trajectory_event_evidence_required')
  const cleanCorrelation = redact({
    ...(text(correlation.taskId || correlation.task_id) ? { task_id: text(correlation.taskId || correlation.task_id) } : {}),
    ...(text(correlation.sessionId || correlation.session_id) ? { session_id: text(correlation.sessionId || correlation.session_id) } : {}),
    ...(text(correlation.traceId || correlation.trace_id) ? { trace_id: text(correlation.traceId || correlation.trace_id) } : {}),
    ...(text(correlation.parentEventId || correlation.parent_event_id) ? { parent_event_id: text(correlation.parentEventId || correlation.parent_event_id) } : {}),
  })
  if (!Object.keys(cleanCorrelation).length) throw new Error('trajectory_event_correlation_required')

  const rawPayload = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
    ? input.payload
    : {}
  const cleanPayload = redact({
    ...rawPayload,
    ...(commit && !Object.hasOwn(rawPayload, 'commit') ? { commit } : {}),
    ...(branch && !Object.hasOwn(rawPayload, 'branch') ? { branch } : {}),
  })
  const rawRecordDigest = text(source.recordDigest || source.record_digest)
  if (rawRecordDigest && !SHA256_REF.test(rawRecordDigest)) throw new Error('trajectory_event_record_digest_invalid')
  const recordDigest = rawRecordDigest || `sha256:${digest(cleanPayload)}`
  const recordVersion = text(source.recordVersion || source.record_version, 120)

  const domainId = text(scope.domainId || scope.domain_id, 160)
  const projectId = text(scope.projectId || scope.project_id, 160)
  const repositoryId = text(scope.repositoryId || scope.repository_id, 200)
  const environment = text(scope.environment, 80)

  const cleanScope = redact({
    tenant_id: tenantId,
    ...(domainId ? { domain_id: domainId } : {}),
    ...(projectId ? { project_id: projectId } : {}),
    ...(repositoryId ? { repository_id: repositoryId } : {}),
    ...(environment ? { environment } : {}),
    data_classification: classification,
  })

  // Keep source strictly aligned with TrajectoryEvent 1.0.0 schema
  // (additionalProperties: false). Commit/branch remain anchored in payload.
  const cleanSource = redact({
    system: required(source.system || 'capital-agent-skills', 'trajectory_event_source_system_required'),
    instance_id: required(source.instanceId || source.instance_id || identity.sessionId || 'local-skills', 'trajectory_event_source_instance_required'),
    adapter: required(source.adapter || 'skills-execution', 'trajectory_event_source_adapter_required'),
    adapter_version: required(source.adapterVersion || source.adapter_version || '1.0.0', 'trajectory_event_source_version_required'),
    native_event_id: nativeId,
    ...(recordVersion ? { record_version: recordVersion } : {}),
    record_digest: recordDigest,
  })

  const event = {
    schema_version: EVENT_SCHEMA_VERSION,
    event_id: eventId,
    event_type: eventType,
    event_category: eventCategory,
    occurred_at: occurredAt,
    recorded_at: iso(input.recordedAt),
    source: cleanSource,
    scope: cleanScope,
    correlation: cleanCorrelation,
    actor: redact({ type: actor.type, id: actor.id }),
    payload: cleanPayload,
    evidence_refs: evidenceRefs,
    privacy: { classification, contains_sensitive_data: false, redaction_applied: true, retention_class: 'standard' },
  }
  return event
}

export function createSignalEvent(input = {}) {
  const signalType = required(input.eventType, 'trajectory_signal_type_required')
  if (!SIGNAL_EVENT_TYPES.includes(signalType)) throw new Error('trajectory_signal_type_unsupported')
  const rawPayload = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
    ? input.payload
    : {}

  let eventCategory = text(input.eventCategory)
  let actor = input.actor
  let payload = { ...rawPayload }

  if (signalType === 'failure.detected') {
    eventCategory = eventCategory || 'tool'
    const code = text(rawPayload.failure_code || rawPayload.reason_code || rawPayload.failure_pattern, 160)
    if (!code) throw new Error('trajectory_signal_failure_code_required')
    payload = {
      ...rawPayload,
      failure_code: text(rawPayload.failure_code, 160) || code,
      reason_code: text(rawPayload.reason_code, 160) || code,
      failure_pattern: text(rawPayload.failure_pattern, 160) || code,
    }
  } else if (signalType === 'test.completed') {
    eventCategory = 'test'
    const status = text(rawPayload.status, 40).toLowerCase()
    if (!['passed', 'failed', 'failure'].includes(status)) throw new Error('trajectory_signal_test_status_invalid')
    const passed = status === 'passed'
    payload = {
      ...rawPayload,
      status,
      passed,
      test_suite: text(rawPayload.test_suite || rawPayload.testSuite, 160) || 'default',
      ...(!passed ? { failure_pattern: text(rawPayload.failure_pattern || rawPayload.reason_code || rawPayload.test_suite, 160) || 'test_failure' } : {}),
    }
  } else if (signalType === 'execution.retried') {
    eventCategory = eventCategory || 'tool'
    const reasonCode = required(rawPayload.reason_code || rawPayload.reason, 'trajectory_signal_retry_reason_required')
    const attempt = rawPayload.attempt === undefined ? 1 : Number(rawPayload.attempt)
    if (!Number.isInteger(attempt) || attempt < 1) throw new Error('trajectory_signal_retry_attempt_invalid')
    payload = { ...rawPayload, reason_code: reasonCode, attempt }
  } else if (signalType === 'execution.recovered') {
    eventCategory = eventCategory || 'tool'
    const reasonCode = required(rawPayload.reason_code || rawPayload.reason, 'trajectory_signal_recovery_reason_required')
    payload = { ...rawPayload, reason_code: reasonCode }
  } else if (signalType === 'human.corrected') {
    eventCategory = 'feedback'
    if (!actor || actor.type !== 'human' || !text(actor.id)) throw new Error('trajectory_signal_human_actor_required')
    const correctionType = text(rawPayload.correction_type || rawPayload.reason_code, 160)
    if (!correctionType) throw new Error('trajectory_signal_correction_type_required')
    payload = {
      ...rawPayload,
      correction_type: text(rawPayload.correction_type, 160) || correctionType,
      reason_code: text(rawPayload.reason_code, 160) || correctionType,
    }
  }

  return createTrajectoryEvent({
    ...input,
    eventType: signalType,
    eventCategory,
    actor: actor || { type: 'agent', id: 'capital-agent-skills' },
    payload,
  })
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
  const syncedPath = join(directory, '.synced-ids')
  let duplicate = false
  let targetEvent = event
  try {
    const current = await lstat(path).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })())
    if (current?.isSymbolicLink() || (current && !current.isFile())) throw new Error('trajectory_event_file_invalid')
    if (current && current.size > 16 * 1024 * 1024) throw new Error('trajectory_event_store_limit')
    if (current) {
      const existing = (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => { try { return JSON.parse(line) } catch { return null } }).find(row => row?.event_id === event.event_id)
      if (existing) {
        duplicate = true
        targetEvent = existing
      }
    }
    if (!duplicate) {
      await appendFile(path, `${JSON.stringify(event)}\n`, { mode: 0o600 })
    }
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
  const syncedSet = new Set(
    (await readFile(syncedPath, 'utf8').catch(() => '')).split('\n').map(s => s.trim()).filter(Boolean),
  )
  let remote = { sent: false, accepted: 0, reason: duplicate && syncedSet.has(targetEvent.event_id) ? 'already_synced' : 'skipped' }
  const isTestEnv = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test')
  const shouldPushRemote = input?.remoteSync !== false
    && (!isTestEnv || input?.remoteConfig || input?.fetchImpl)
    && (!duplicate || !syncedSet.has(targetEvent.event_id))
  if (shouldPushRemote) {
    remote = await pushTrajectoryEventsRemote([targetEvent], {
      config: input?.remoteConfig || null,
      fetchImpl: input?.fetchImpl || globalThis.fetch,
      timeoutMs: input?.remoteTimeoutMs || 2500,
    }).catch(() => ({ sent: false, accepted: 0, reason: 'remote_push_error' }))
    if (remote?.sent === true && remote?.verified === true && Number(remote?.accepted || 0) >= 1 && Number(remote?.rejected || 0) === 0 && !syncedSet.has(targetEvent.event_id)) {
      await appendFile(syncedPath, `${targetEvent.event_id}\n`, { mode: 0o600 }).catch(() => {})
    }
  }
  return { path: '.cap/trajectory/events.jsonl', event: targetEvent, ...(duplicate ? { duplicate: true } : {}), remote }
}

export async function appendSignalEvent(repoPath, input) {
  const signalEvent = createSignalEvent(input)
  return appendTrajectoryEvent(repoPath, {
    ...input,
    eventId: signalEvent.event_id,
    eventType: signalEvent.event_type,
    eventCategory: signalEvent.event_category,
    occurredAt: signalEvent.occurred_at,
    recordedAt: signalEvent.recorded_at,
    actor: signalEvent.actor,
    payload: signalEvent.payload,
  })
}
