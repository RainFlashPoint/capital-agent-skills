import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendTrajectoryEvent, createTrajectoryEvent } from '../runtime/trajectory/event-producer.mjs'

const identity = { taskId: 'task-001', sessionId: 'session-001', branch: 'feature/test', commit: 'a'.repeat(40) }
const base = { eventType: 'execution.completed', eventCategory: 'test', identity, source: { nativeEventId: 'action-001' }, scope: { tenantId: 'tenant-a', repositoryId: 'repo-a' }, correlation: { taskId: 'task-001', sessionId: 'session-001', traceId: 'trace-001' }, payload: { status: 'passed' }, evidenceRefs: [{ kind: 'receipt', uri: 'file:.cap/execution/action-001/gate.json', authority: 'source_authoritative' }] }

test('creates redacted correlated execution events', () => {
  const event = createTrajectoryEvent({ ...base, payload: { status: 'failed', password: 'secret', note: 'token=sk-123456789012' } })
  assert.equal(event.schema_version, '1.0.0')
  assert.equal(event.scope.tenant_id, 'tenant-a')
  assert.equal(event.correlation.task_id, 'task-001')
  assert.equal(event.correlation.session_id, 'session-001')
  assert.doesNotMatch(JSON.stringify(event), /secret|sk-123456789012/)
  assert.equal(event.evidence_refs[0].authority, 'source_authoritative')
})

test('records success, failure, recovery and human correction as distinct events', () => {
  const types = ['execution.started', 'execution.failed', 'execution.recovered', 'human.corrected']
  const events = types.map((eventType, index) => createTrajectoryEvent({ ...base, eventType, eventCategory: eventType === 'human.corrected' ? 'feedback' : 'test', source: { nativeEventId: `action-${index}` }, payload: { status: eventType } }))
  assert.deepEqual(events.map(event => event.event_type), types)
  assert.equal(new Set(events.map(event => event.event_id)).size, types.length)
})

test('requires explicit tenant, correlation and evidence authority', () => {
  assert.throws(() => createTrajectoryEvent({ ...base, scope: {} }), /tenant_required/)
  assert.throws(() => createTrajectoryEvent({ ...base, correlation: {} }), /correlation_required/)
  assert.throws(() => createTrajectoryEvent({ ...base, evidenceRefs: [{ kind: 'receipt', uri: 'file:x', authority: 'inferred' }] }), /evidence_invalid/)
})

test('appends JSONL events without touching source files', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'skills-trajectory-'))
  try {
    const result = await appendTrajectoryEvent(repo, base)
    const content = await readFile(join(repo, result.path), 'utf8')
    assert.equal(JSON.parse(content).event_id, result.event.event_id)
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})

test('deduplicates concurrent appends by event id and rejects symlinked cap parents', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'skills-trajectory-lock-'))
  try {
    const [first, second] = await Promise.all([appendTrajectoryEvent(repo, base), appendTrajectoryEvent(repo, base)])
    assert.equal(first.event.event_id, second.event.event_id)
    assert.equal(Boolean(first.duplicate) || Boolean(second.duplicate), true)
    const content = await readFile(join(repo, '.cap/trajectory/events.jsonl'), 'utf8')
    assert.equal(content.trim().split('\n').length, 1)
  } finally { await rm(repo, { recursive: true, force: true }) }
})

test('event identity stays stable when retries record different occurrence times', () => {
  const first = createTrajectoryEvent({ ...base, occurredAt: '2026-11-29T00:00:00.000Z' })
  const retry = createTrajectoryEvent({ ...base, occurredAt: '2026-11-29T00:00:01.000Z' })
  assert.equal(first.event_id, retry.event_id)
})

test('rejects a symlinked .cap parent before creating trajectory files', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'skills-trajectory-parent-'))
  const target = await mkdtemp(join(tmpdir(), 'skills-trajectory-target-'))
  try {
    const { symlink } = await import('node:fs/promises')
    await symlink(target, join(repo, '.cap'))
    await assert.rejects(appendTrajectoryEvent(repo, base), /trajectory_event_parent_invalid/)
  } finally { await rm(repo, { recursive: true, force: true }); await rm(target, { recursive: true, force: true }) }
})
